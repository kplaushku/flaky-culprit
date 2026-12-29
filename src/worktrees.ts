import { mkdtempSync } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Exit, git, runShell } from './processes.ts';
import type { Lab, Outcome } from './search.ts';

export interface Commit {
  hash: string;
  short: string;
  subject: string;
}

export interface Commands {
  setup?: string;
  test: string;
  timeoutSeconds?: number;
}

export async function listCommits(repository: string, good: string, bad: string): Promise<Commit[]> {
  const goodHash = await resolveCommit(repository, good);
  const badHash = await resolveCommit(repository, bad);
  const log = async (...range: string[]) => {
    const format = '--format=%H%x00%h%x00%P%x00%s';
    const output = await git(repository, 'log', '--first-parent', '--no-show-signature', format, ...range);
    return output.split('\n').filter(Boolean).map(parseLogLine);
  };
  const after = await log('--reverse', `${goodHash}..${badHash}`);
  if (after.length === 0) {
    throw new Error(`There are no commits to search: ${bad} does not come after ${good}.`);
  }
  // the range must start right after the good commit
  const parent = after[0].parents[0];
  if (parent !== goodHash) {
    throw new Error(
      `${good} is not on the first-parent history of ${bad}. ` +
        (parent
          ? `The last commit there that it contains is ${parent.slice(0, 10)}: use that one if it is good too.`
          : 'If this is a shallow clone, fetch the rest with: git fetch --unshallow'),
    );
  }
  return [...(await log('-1', goodHash)), ...after];
}

async function resolveCommit(repository: string, revision: string): Promise<string> {
  try {
    return await git(repository, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`);
  } catch (error) {
    const outside = (error as Error).message.includes('not a git repository');
    throw new Error(
      outside
        ? 'This is not a git repository. Run flaky-culprit inside the one to search.'
        : `"${revision}" is not a commit in this repository.`,
      { cause: error },
    );
  }
}

function parseLogLine(line: string): Commit & { parents: string[] } {
  const [hash, short, parents, subject] = line.split('\0');
  return { hash, short, parents: parents.split(' '), subject };
}

/** Tests commits in temporary worktrees. */
export class Worktrees implements Lab {
  readonly #repository: string;
  readonly #commits: Commit[];
  readonly #commands: Commands;
  readonly #signal: AbortSignal;
  readonly #root = mkdtempSync(join(tmpdir(), 'flaky-culprit-'));
  readonly #added = new Set<number>();

  constructor(repository: string, commits: Commit[], commands: Commands, signal: AbortSignal) {
    this.#repository = repository;
    this.#commits = commits;
    this.#commands = commands;
    this.#signal = signal;
  }

  async setUp(commit: number): Promise<{ ok: boolean; seconds: number }> {
    const start = performance.now();
    const { hash } = this.#commits[commit];
    await git(this.#repository, 'worktree', 'add', '--detach', '--quiet', this.#path(commit), hash);
    this.#added.add(commit);
    const { setup } = this.#commands;
    const ok = setup === undefined || (await this.#shell(setup, commit)).code === 0;
    return { ok, seconds: (performance.now() - start) / 1000 };
  }

  async run(commit: number): Promise<{ outcome: Outcome; seconds: number }> {
    const exit = await this.#shell(this.#commands.test, commit, this.#commands.timeoutSeconds);
    return { outcome: outcomeOf(exit), seconds: exit.seconds };
  }

  async discard(commit: number): Promise<void> {
    const path = this.#path(commit);
    // git refuses to remove a damaged worktree
    await rm(path, { recursive: true, force: true, maxRetries: 3 });
    await git(this.#repository, 'worktree', 'remove', '--force', path);
    this.#added.delete(commit);
  }

  async close(): Promise<void> {
    for (const commit of this.#added) await this.discard(commit);
    await rm(this.#root, { recursive: true, force: true });
  }

  async lastOutput(): Promise<string> {
    return (await readFile(this.#outputFile, 'utf8')).trimEnd().split('\n').slice(-15).join('\n');
  }

  async #shell(command: string, commit: number, timeoutSeconds?: number): Promise<Exit> {
    const file = await open(this.#outputFile, 'w');
    try {
      const options = {
        directory: this.#path(commit),
        output: file.fd,
        timeoutSeconds,
        signal: this.#signal,
      };
      return await runShell(command, options);
    } finally {
      await file.close();
    }
  }

  get #outputFile(): string {
    return join(this.#root, 'output.log');
  }

  #path(commit: number): string {
    return join(this.#root, this.#commits[commit].short);
  }
}

function outcomeOf({ code, timedOut }: Exit): Outcome {
  if (timedOut) return 'fail';
  if (code === 0) return 'pass';
  // 125: same as git bisect run. 126 and 127: the command could not start
  return code === 125 || code === 126 || code === 127 ? 'untestable' : 'fail';
}
