import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRepository } from '../demo/repository.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

test('finds the commit that let two responses race', async (t) => {
  const { repository, start } = workspace(t);
  const { good, culprit, bad } = createRepository(repository);
  const search = ['--good', good, '--setup', 'node --check page.js', '--test', 'node page.test.js'];
  const { code, stdout } = await start(...search, '--confidence', '0.999', '--json');
  const result = JSON.parse(stdout);
  assert.equal(result.status, 'found');
  assert.equal(result.culprit, culprit);
  assert.equal(code, 0);

  const at = (hash: string) => result.commits.find((commit: { commit: string }) => commit.commit === hash);
  assert.ok(at(culprit).probability >= 0.999);
  assert.ok(at(culprit).failures > 0 || at(bad).failures > 0);
  assert.equal(at(good).failures, 0);
});

test('counts a run over the time limit as a failure and stops what it started', async (t) => {
  const { repository, start, temporary } = workspace(t);
  numberedCommits(repository, 6);
  const pids = join(temporary, '..', 'pids');
  const command = `if [ $(cat number) -ge 4 ]; then sleep 60 & echo $! >> '${pids}'; wait; fi`;
  const { code, stdout } = await start('--good', 'HEAD~5', '--test', command, '--timeout', '0.5', '--json');
  assert.equal(code, 0);
  assert.equal(culpritOf(stdout), 'Commit 4');
  const started = readFileSync(pids, 'utf8').trim().split('\n').map(Number);
  assert.ok(started.length >= 3);
  assert.deepEqual(started.filter(isRunning), []);
});

test('stops a server that the test left running', async (t) => {
  const { repository, start, temporary } = workspace(t);
  numberedCommits(repository, 6);
  const pids = join(temporary, '..', 'pids');
  const command = `sleep 30 & echo $! >> '${pids}'; test $(cat number) -lt 4`;
  assert.equal((await start('--good', 'HEAD~5', '--test', command)).code, 0);
  const servers = readFileSync(pids, 'utf8').trim().split('\n').map(Number);
  await waitFor(() => !servers.some(isRunning) || undefined);
});

test('removes the worktrees on Ctrl-C, even one that the test damaged, and stops the test', async (t) => {
  const { repository, start, temporary } = workspace(t);
  numberedCommits(repository, 6);
  const pid = join(temporary, '..', 'pid');
  const running = start('--good', 'HEAD~5', '--test', `rm .git; echo $$ > '${pid}'; sleep 60`);
  const child = await waitFor(() => Number(readFileSync(pid, 'utf8')) || undefined);
  assert.equal(worktrees(repository), 2);
  running.process.kill('SIGINT');
  const { code, stderr } = await running;
  assert.equal(code, 130);
  assert.match(stderr, /stopped by SIGINT, worktrees removed/);
  assert.equal(isRunning(child), false);
});

test('removes the worktrees when nobody reads its output any more', async (t) => {
  const { repository, start } = workspace(t);
  numberedCommits(repository, 6);
  const running = start('--good', 'HEAD~5', '--test', 'sleep 0.1');
  running.process.stderr.once('data', () => running.process.stderr.destroy());
  assert.equal((await running).code, 1);
});

test('leaves commits out that cannot be tested, and names the range they hide', async (t) => {
  const { repository, start } = workspace(t);
  numberedCommits(repository, 12);
  const command = 'n=$(cat number); case $n in 6|7) exit 125;; 8) not-a-command;; *) [ $n -lt 7 ];; esac';
  const { code, stdout } = await start('--good', 'HEAD~11', '--test', command);
  assert.equal(code, 3);
  assert.match(stdout, /One of 4 commits made the test flaky, with probability 9\d\.\d%/);
  assert.match(
    stdout,
    />.*untestable.*Commit 6\n>.*untestable.*Commit 7\n>.*untestable.*Commit 8\n>.*Commit 9\n/,
  );
});

test('treats a commit whose setup fails as untestable', async (t) => {
  const { repository, start } = workspace(t);
  numberedCommits(repository, 12);
  const { code, stdout, stderr } = await start(
    '--good',
    'HEAD~11',
    '--setup',
    'case $(cat number) in 5|6|7) exit 1;; esac',
    '--test',
    'test $(cat number) -lt 9',
  );
  assert.equal(code, 0);
  assert.match(stdout, /made the test flaky.*\n> .*Commit 9\n/s);
  assert.match(stderr, /setup failed after/);
});

test('shows why the bad commit cannot be tested', async (t) => {
  const { repository, start } = workspace(t);
  numberedCommits(repository, 3);
  const { code, stdout, stderr } = await start(
    '--good',
    'HEAD~2',
    '--setup',
    'echo no such package; exit 1',
    '--test',
    'true',
  );
  assert.equal(code, 3);
  assert.match(stdout, /The bad commit [0-9a-f]+ cannot be tested/);
  assert.match(stderr, /Last output:\nno such package/);
});

test('explains what to do about each wrong argument', async (t) => {
  const { repository, start } = workspace(t);
  assert.match(
    (await start('--good', 'HEAD~2', '--test', 'true')).stderr,
    /This is not a git repository. Run/,
  );
  numberedCommits(repository, 3);
  const git = gitIn(repository);
  git('switch', '--quiet', '--create', 'side', 'HEAD~1');
  git('commit', '--quiet', '--allow-empty', '--message', 'Side');
  git('switch', '--quiet', 'main');
  git('merge', '--quiet', '--no-ff', '--message', 'Merge', 'side');

  const cases: [string[], number, RegExp][] = [
    [['--test', 'true'], 2, /--good is missing/],
    [['--good', 'HEAD~2'], 2, /--test is missing/],
    [
      ['--good', 'HEAD~2', '--test', 'true', '--confidence', '95'],
      2,
      /--confidence must be at least 0.5 and less than 1, not "95"/,
    ],
    [['--good', 'HEAD~2', '--test', 'true', '--max-runs', '1e9.5'], 2, /--max-runs must be a whole number/],
    [['--good', 'HEAD~2', '--test', 'true', '--timeout', ''], 2, /--timeout must be a number of seconds/],
    [['--good', 'nowhere', '--test', 'true'], 1, /"nowhere" is not a commit in this repository/],
    [['--good', '--all', '--test', 'true'], 2, /--good/],
    [['--good=--all', '--test', 'true'], 1, /"--all" is not a commit in this repository/],
    [['--good', 'HEAD', '--bad', 'HEAD~1', '--test', 'true'], 1, /HEAD~1 does not come after HEAD/],
    [
      ['--good', 'side', '--test', 'true'],
      1,
      /side is not on the first-parent history of HEAD.*use that one if it is good/,
    ],
  ];
  for (const [args, expected, message] of cases) {
    const { code, stderr } = await start(...args);
    assert.match(stderr, message);
    assert.equal(code, expected, args.join(' '));
  }
});

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'flaky-culprit-test-'));
  const repository = mkdtempSync(join(root, 'repository-'));
  const temporary = mkdtempSync(join(root, 'tmp-'));
  const started: ChildProcess[] = [];
  t.after(async () => {
    try {
      for (const child of started.filter(({ exitCode }) => exitCode === null)) {
        child.kill();
        await once(child, 'close');
      }
      const left = readdirSync(temporary).filter((name) => name.startsWith('flaky-culprit'));
      assert.deepEqual(left, [], 'temporary files left behind');
      assert.equal(worktrees(repository), 1, 'worktrees left behind');
      assert.equal(gitIn(repository)('status', '--porcelain'), '', 'checkout changed');
      assert.equal(gitIn(repository)('rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'branch changed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function start(...args: string[]) {
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
      cwd: repository,
      env: { ...env, TMPDIR: temporary },
    });
    started.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text) => {
      stdout += text;
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
    });
    const result = once(child, 'close').then(([code]) => ({ code, stdout, stderr }));
    return Object.assign(result, { process: child });
  }

  return { repository, temporary, start };
}

function numberedCommits(repository: string, commits: number): void {
  const git = gitIn(repository);
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  for (let n = 1; n <= commits; n++) {
    writeFileSync(join(repository, 'number'), `${n}\n`);
    git('add', 'number');
    git('commit', '--quiet', '--message', `Commit ${n}`);
  }
}

function gitIn(repository: string) {
  return (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
}

function worktrees(repository: string): number {
  return gitIn(repository)('worktree', 'list').split('\n').length;
}

function culpritOf(stdout: string): string {
  const { culprit, commits } = JSON.parse(stdout);
  return commits.find((commit: { commit: string }) => commit.commit === culprit).subject;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      const value = read();
      if (value !== undefined) return value;
    } catch {}
    await sleep(50);
  }
  throw new Error('waited 10 seconds for nothing');
}
