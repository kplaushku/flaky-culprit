#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { parseArgs } from 'node:util';
import { describe, Progress, toJson } from './output.ts';
import { DEFAULTS, type Options, search } from './search.ts';
import { type Commands, listCommits, Worktrees } from './worktrees.ts';

const USAGE = `Usage: flaky-culprit --good <rev> --test <command> [options]

Finds the commit that made a test flaky, and says how sure it is.

  --good <rev>         a commit where the test was not flaky yet
  --bad <rev>          a commit where it fails sometimes (default: HEAD)
  --test <command>     runs the test: exit code 0 is a pass, 125 means that the
                       commit cannot be tested, anything else is a failure
  --setup <command>    prepares a fresh checkout, for example "npm ci"
  --confidence <p>     stop when one commit is this likely (default: ${DEFAULTS.confidence})
  --max-runs <n>       stop after this many runs of the test (default: ${DEFAULTS.maxRuns})
  --timeout <seconds>  count a run that takes longer as a failure
  --background <rate>  how often the test failed already before it became flaky,
                       for whatever reason (default: ${DEFAULTS.background})
  --json               print the result as JSON
  --version, --help

Commands run with sh, at the root of a temporary worktree of the commit.
Exit codes: 0 culprit found, 1 error, 2 wrong usage, 3 no culprit found.`;

class UsageError extends Error {}

class Interrupted extends Error {
  readonly exitCode: number;
  constructor(signal: NodeJS.Signals) {
    super(`stopped by ${signal}, worktrees removed`);
    this.exitCode = 128 + constants.signals[signal];
  }
}

type Arguments = Options & Commands & { good: string; bad: string; json: boolean };

function readArguments(args: string[]): Arguments | 'help' | 'version' {
  const { values } = parse(args);
  if (values.help) return 'help';
  if (values.version) return 'version';
  if (!values.good) throw new UsageError('--good is missing.');
  if (!values.test) throw new UsageError('--test is missing.');
  const { good, bad, test, setup, json } = values;
  const number = (
    name: 'confidence' | 'max-runs' | 'timeout' | 'background',
    ok: (x: number) => boolean,
    rule: string,
  ) => {
    const text = values[name] as string;
    if (text.trim() === '' || !ok(Number(text)))
      throw new UsageError(`--${name} must be ${rule}, not "${text}".`);
    return Number(text);
  };
  return {
    ...DEFAULTS,
    good,
    bad,
    test,
    setup,
    json,
    confidence: number('confidence', (x) => x >= 0.5 && x < 1, 'at least 0.5 and less than 1'),
    maxRuns: number('max-runs', (x) => Number.isSafeInteger(x) && x >= 10, 'a whole number from 10 up'),
    background: number('background', (x) => x >= 0 && x <= 0.5, 'from 0 to 0.5'),
    timeoutSeconds:
      values.timeout === undefined
        ? undefined
        : number('timeout', (x) => x > 0 && x <= 86_400, 'a number of seconds above 0, a day at most'),
  };
}

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        good: { type: 'string' },
        bad: { type: 'string', default: 'HEAD' },
        test: { type: 'string' },
        setup: { type: 'string' },
        confidence: { type: 'string', default: String(DEFAULTS.confidence) },
        'max-runs': { type: 'string', default: String(DEFAULTS.maxRuns) },
        timeout: { type: 'string' },
        background: { type: 'string', default: String(DEFAULTS.background) },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean' },
        version: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

async function main(args: string[]): Promise<number> {
  const options = readArguments(args);
  if (options === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (options === 'version') {
    console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }

  const interrupt = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => interrupt.abort(new Interrupted(signal)));
  }
  // a closed pipe must not skip the cleanup
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error) => interrupt.abort(error));
  }
  const repository = process.cwd();
  const commits = await listCommits(repository, options.good, options.bad);
  const worktrees = new Worktrees(repository, commits, options, interrupt.signal);
  try {
    const progress = new Progress(commits, (text) => process.stderr.write(text));
    console.error(
      `Searching the ${commits.length - 1} commits after ${commits[0].short}. Each line is a visit to a commit: a dot for a pass,\n` +
        'an F for a failure, then the most likely culprit so far.\n',
    );
    const result = await search(commits.length, progress.watch(worktrees), options, (leader) =>
      progress.update(leader),
    );
    progress.endLine();
    console.error();
    console.log(options.json ? toJson(result, commits) : describe(result, commits));
    if (result.status === 'untestable') console.error(`Last output:\n${await worktrees.lastOutput()}`);
    return result.status === 'found' ? 0 : 3;
  } finally {
    await worktrees.close();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`flaky-culprit: ${error.message}\nTry: flaky-culprit --help`);
    process.exitCode = 2;
  } else {
    console.error(`\nflaky-culprit: ${(error as Error).message}`);
    process.exitCode = error instanceof Interrupted ? error.exitCode : 1;
  }
}
