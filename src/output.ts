import type { Lab, Leader, Result } from './search.ts';
import type { Commit } from './worktrees.ts';

export class Progress {
  readonly #commits: Commit[];
  readonly #write: (text: string) => void;
  #current: number | undefined;
  #leader: Leader | undefined;

  constructor(commits: Commit[], write: (text: string) => void) {
    this.#commits = commits;
    this.#write = write;
  }

  watch(lab: Lab): Lab {
    return {
      setUp: async (commit) => {
        this.#startLine(commit);
        const setUp = await lab.setUp(commit);
        this.#write(`${setUp.ok ? 'setup' : 'setup failed after'} ${duration(setUp.seconds)}`.padEnd(14));
        return setUp;
      },
      run: async (commit) => {
        if (commit !== this.#current) {
          this.#startLine(commit);
          this.#write(''.padEnd(14));
        }
        const run = await lab.run(commit);
        this.#write({ pass: '.', fail: 'F', untestable: '?' }[run.outcome]);
        return run;
      },
      discard: (commit) => lab.discard(commit),
    };
  }

  update(leader: Leader): void {
    this.#leader = leader;
  }

  endLine(): void {
    if (this.#current === undefined) return;
    const { last, probability } = this.#leader ?? { last: 0, probability: 0 };
    this.#write(this.#leader ? `  (${this.#commits[last].short} ${percent(probability)})\n` : '\n');
    this.#current = undefined;
  }

  #startLine(commit: number): void {
    this.endLine();
    this.#current = commit;
    this.#write(`${this.#commits[commit].short}  `);
  }
}

export function describe(result: Result, commits: Commit[]): string {
  const { status, leader, evidence, runs } = result;
  const good = commits[0].short;
  const bad = commits[commits.length - 1].short;
  const culprit = commits[leader.last];
  const cost =
    `${count(runs, 'run')} in ${duration(result.runSeconds)}, ` +
    `${count(result.setups, 'setup')} in ${duration(result.setupSeconds)}.`;

  switch (status) {
    case 'not-reproduced':
      return [
        `The test passed ${runs} times in a row at the bad commit ${bad}, so there is no failure to trace.`,
        `If it is the right test, it fails less than about once in ${Math.round(runs / 3)} runs. Raise --max-runs to keep trying.`,
      ].join('\n');
    case 'untestable':
      return `The bad commit ${bad} cannot be tested, so there is no failure to trace.`;
    case 'flaky-before':
      return [
        `The test was flaky before this range: it failed ${evidence.failures[0]} of ${evidence.failures[0] + evidence.passes[0]} runs at the good commit ${good}.`,
        `Search again with an older --good. ${cost}`,
      ].join('\n');
    case 'narrowed':
      return [
        `One of ${leader.last - leader.first + 1} commits made the test flaky, with probability ${percent(leader.probability)}.`,
        `They cannot be told apart, because the ones before ${culprit.short} cannot be tested. ${cost}`,
        '',
        table(result, commits),
      ].join('\n');
    case 'undecided':
      return [
        `Not sure enough after ${count(runs, 'run')}. The most likely culprit is ${culprit.short}, with probability ${percent(leader.probability)}.`,
        `Search again with a higher --max-runs, or accept a lower --confidence. ${cost}`,
        '',
        table(result, commits),
      ].join('\n');
    case 'found':
      return [
        `${culprit.short} made the test flaky, with probability ${percent(leader.probability)}.`,
        `Since then it fails about ${Math.round(100 * result.failureRate)}% of the time. ${cost}`,
        '',
        table(result, commits),
      ].join('\n');
  }
}

function table({ belief, evidence, leader, untestable }: Result, commits: Commit[]): string {
  const likely = belief.culprit
    .map((probability, commit) => ({ probability, commit }))
    .sort((a, b) => b.probability - a.probability)
    .slice(0, 5)
    .map(({ commit }) => commit);
  const width = commits.reduce((longest, { short }) => Math.max(longest, short.length), 0);
  const rows = commits.flatMap(({ short, subject }, k) => {
    const runs = evidence.passes[k] + evidence.failures[k];
    const leads = k >= leader.first && k <= leader.last;
    if (runs === 0 && !untestable.has(k) && !likely.includes(k) && !leads) return [];
    const seen = untestable.has(k)
      ? 'untestable'
      : runs === 0
        ? 'not run'
        : `${evidence.failures[k]} of ${runs}`;
    return [
      `${leads ? '>' : ' '} ${short.padEnd(width)}  ${seen.padStart(10)}  ` +
        `${percent(belief.culprit[k]).padStart(11)}  ${subject}`,
    ];
  });
  return [`  ${'commit'.padEnd(width)}  ${'failed'.padStart(10)}  probability`, ...rows].join('\n');
}

export function toJson(result: Result, commits: Commit[]): string {
  const { status, leader, belief, evidence, untestable } = result;
  const { runs, runSeconds, setups, setupSeconds, failureRate } = result;
  return JSON.stringify(
    {
      status,
      culprit: status === 'found' ? commits[leader.last].hash : null,
      probability: leader.probability,
      failureRate,
      runs,
      runSeconds,
      setups,
      setupSeconds,
      commits: commits.map(({ hash, subject }, k) => ({
        commit: hash,
        subject,
        probability: belief.culprit[k],
        passes: evidence.passes[k],
        failures: evidence.failures[k],
        untestable: untestable.has(k),
      })),
    },
    null,
    2,
  );
}

/** Rounds down: 99.96% must not read as 100%. */
function percent(x: number): string {
  return `${(Math.floor(1000 * x) / 10).toFixed(1)}%`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function duration(seconds: number): string {
  if (seconds < 59.95) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m ${whole % 60}s`;
}
