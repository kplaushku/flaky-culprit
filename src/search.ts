import { type Belief, believe, createModel, type Evidence } from './model.ts';
import { createPlanner, type Planner, type Prospects } from './planner.ts';

export type Outcome = 'pass' | 'fail' | 'untestable';

/** Runs commits: worktrees in the CLI, a simulation in the benchmark. */
export interface Lab {
  setUp(commit: number): Promise<{ ok: boolean; seconds: number }>;
  run(commit: number): Promise<{ outcome: Outcome; seconds: number }>;
  discard(commit: number): Promise<void>;
}

export interface Options {
  /** Stop at this probability. */
  confidence: number;
  maxRuns: number;
  /** Failure rate before the culprit. */
  background: number;
  /** Worktrees kept at the same time. */
  worktrees: number;
  /** Replaced by the benchmark. */
  planner?: Planner;
}

export const DEFAULTS = {
  confidence: 0.95,
  maxRuns: 1000,
  // docs/decisions/0002
  background: 0.002,
  worktrees: 3,
} satisfies Options;

/** The most likely commit, or a range that cannot be split. */
export interface Leader {
  first: number;
  last: number;
  probability: number;
}

export type Status = 'found' | 'narrowed' | 'flaky-before' | 'undecided' | 'not-reproduced' | 'untestable';

export interface Result {
  status: Status;
  leader: Leader;
  belief: Belief;
  failureRate: number;
  evidence: Evidence;
  untestable: ReadonlySet<number>;
  runs: number;
  runSeconds: number;
  setups: number;
  setupSeconds: number;
}

/** Failures to see at the bad commit before searching. */
const REPRODUCTIONS = 3;
const REPRODUCTION_SHARE = 0.2;

export async function search(
  commits: number,
  lab: Lab,
  options: Options,
  onBelief: (leader: Leader) => void = () => {},
): Promise<Result> {
  const model = createModel(options.background);
  const choose = options.planner ?? createPlanner(model);
  const evidence: Evidence = { passes: Array(commits).fill(0), failures: Array(commits).fill(0) };
  const untestable = new Set<number>();
  const spent = { runs: 0, runSeconds: 0, setups: 0, setupSeconds: 0 };
  /** Least recently used first. */
  const ready: number[] = [];

  async function test(commit: number): Promise<void> {
    if (ready.includes(commit)) {
      ready.splice(ready.indexOf(commit), 1);
    } else {
      if (ready.length === options.worktrees) await lab.discard(ready.shift() as number);
      const { ok, seconds } = await lab.setUp(commit);
      spent.setups++;
      spent.setupSeconds += seconds;
      if (!ok) {
        untestable.add(commit);
        return lab.discard(commit);
      }
    }
    ready.push(commit);
    const { outcome, seconds } = await lab.run(commit);
    spent.runs++;
    spent.runSeconds += seconds;
    if (outcome === 'pass') evidence.passes[commit]++;
    else if (outcome === 'fail') evidence.failures[commit]++;
    else untestable.add(commit);
  }

  /** Broken commits come in stretches, so their neighbours are less promising. */
  function chanceOfTesting(commit: number): number {
    if (untestable.has(commit)) return 0;
    if (untestable.size === 0 || evidence.passes[commit] + evidence.failures[commit] > 0) return 1;
    const distance = Math.min(...[...untestable].map((broken) => Math.abs(broken - commit)));
    return 1 - 2 ** -distance;
  }

  function finish(status: Status): Result {
    const belief = believe(model, evidence);
    const leader = findLeader(belief.culprit, untestable);
    const atRates = belief.joint[leader.last];
    const failureRate =
      atRates.reduce((sum, weight, j) => sum + weight * model.rates[j], 0) / belief.culprit[leader.last];
    return { status, leader, belief, failureRate, evidence, untestable, ...spent };
  }

  const bad = commits - 1;
  while (evidence.failures[bad] < REPRODUCTIONS && spent.runs < options.maxRuns * REPRODUCTION_SHARE) {
    await test(bad);
    if (untestable.has(bad)) return finish('untestable');
  }
  if (evidence.failures[bad] === 0) return finish('not-reproduced');

  for (;;) {
    const belief = believe(model, evidence);
    const leader = findLeader(belief.culprit, untestable);
    onBelief(leader);
    if (leader.probability >= options.confidence) {
      return finish(leader.first < leader.last ? 'narrowed' : leader.last === 0 ? 'flaky-before' : 'found');
    }
    const prospects: Prospects = {
      chance: chanceOfTesting,
      setupSeconds: (commit) => (ready.includes(commit) ? 0 : spent.setupSeconds / spent.setups),
      runSeconds: spent.runSeconds / spent.runs,
    };
    const next = spent.runs < options.maxRuns ? choose(belief, prospects) : undefined;
    if (next === undefined) return finish('undecided');
    await test(next);
  }
}

function findLeader(culprit: number[], untestable: ReadonlySet<number>): Leader {
  let leader: Leader = { first: 0, last: 0, probability: 0 };
  let first = 0;
  let probability = 0;
  for (let k = 0; k < culprit.length; k++) {
    probability += culprit[k];
    if (untestable.has(k) && k < culprit.length - 1) continue;
    if (probability > leader.probability) leader = { first, last: k, probability };
    first = k + 1;
    probability = 0;
  }
  return leader;
}
