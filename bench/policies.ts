import { createModel } from '../src/model.ts';
import { createPlanner, type Planner } from '../src/planner.ts';
import { DEFAULTS, type Options, search } from '../src/search.ts';
import { seededRandom, simulatedLab } from './simulated-lab.ts';

export const COMMITS = 100;
export const RUN_SECONDS = 5;

export interface Scenario {
  rate: number;
  setupSeconds: number;
  background?: number;
}

export interface Trial {
  right: boolean;
  runs: number;
  setups: number;
  minutes: number;
  reached: { stated: number; right: boolean }[];
}

export const LEVELS = [0.5, 0.8, 0.9, 0.95, 0.99];

export type Policy = (scenario: Scenario, culprit: number, random: () => number) => Trial | Promise<Trial>;

const model = createModel(DEFAULTS.background);
const singleRuns = createPlanner(model, [1]);
const freeSetups: Planner = (belief, prospects) =>
  singleRuns(belief, { ...prospects, setupSeconds: () => 0 });

export const POLICIES = {
  'git bisect': bisect(() => ({ perStep: 1 })),
  'bisect, 10 runs per step': bisect(() => ({ perStep: 10 })),
  'bisect, 100 runs per step': bisect(() => ({ perStep: 100 })),
  'bisect, N from the measured rate': bisect(measureThenChoose),
  'information per run': flakyCulprit({ planner: freeSetups }),
  'information per second, single runs': flakyCulprit({ planner: singleRuns }),
  'flaky-culprit': flakyCulprit({}),
  'flaky-culprit --background 0': flakyCulprit({ background: 0 }),
  'flaky-culprit --background 0.01': flakyCulprit({ background: 0.01 }),
  'flaky-culprit, 1 worktree': flakyCulprit({ worktrees: 1 }),
  'flaky-culprit, 2 worktrees': flakyCulprit({ worktrees: 2 }),
  'flaky-culprit, a worktree per commit': flakyCulprit({ worktrees: COMMITS + 1 }),
  'information per run, a worktree each': flakyCulprit({ planner: freeSetups, worktrees: COMMITS + 1 }),
} satisfies Record<string, Policy>;

export function flakyCulprit(changes: Partial<Options>): Policy {
  return async (scenario, culprit, random) => {
    const lab = simulatedLab({ ...scenario, culprit, runSeconds: RUN_SECONDS }, random);
    const reached: Trial['reached'] = [];
    const result = await search(COMMITS + 1, lab, { ...DEFAULTS, ...changes }, ({ last, probability }) => {
      for (const level of LEVELS.slice(reached.length)) {
        if (probability >= level) reached.push({ stated: probability, right: last === culprit });
      }
    });
    return {
      right: result.status === 'found' && result.leader.last === culprit,
      runs: result.runs,
      setups: result.setups,
      minutes: (result.runSeconds + result.setupSeconds) / 60,
      reached,
    };
  };
}

/** Bisection with up to N runs per step. */
export function bisect(
  choose: (scenario: Scenario, random: () => number) => { perStep: number; runs?: number; setups?: number },
): Policy {
  return (scenario, culprit, random) => {
    const { rate, background = 0, setupSeconds } = scenario;
    let { perStep, runs = 0, setups = 0 } = choose(scenario, random);
    let good = 0;
    let bad = COMMITS;
    while (bad - good > 1) {
      const middle = Math.floor((good + bad) / 2);
      setups++;
      let failed = false;
      for (let run = 0; run < perStep && !failed; run++) {
        runs++;
        failed = random() < (middle >= culprit ? rate : background);
      }
      if (failed) bad = middle;
      else good = middle;
    }
    const minutes = (runs * RUN_SECONDS + setups * setupSeconds) / 60;
    return { right: bad === culprit, runs, setups, minutes, reached: [] };
  };
}

/** N from the failure rate measured at the bad commit. */
function measureThenChoose({ rate }: Scenario, random: () => number) {
  let failures = 0;
  let runs = 0;
  while (failures < 10) {
    runs++;
    if (random() < rate) failures++;
  }
  const missPerStep = 0.05 / Math.ceil(Math.log2(COMMITS));
  const measured = failures / runs;
  const perStep = measured === 1 ? 1 : Math.ceil(Math.log(missPerStep) / Math.log(1 - measured));
  return { perStep, runs, setups: 1 };
}

export async function runTrials(policy: Policy, scenario: Scenario, trials: number): Promise<Trial[]> {
  const culprits = seededRandom(1);
  const results: Trial[] = [];
  for (let trial = 0; trial < trials; trial++) {
    const culprit = 1 + Math.floor(culprits() * COMMITS);
    results.push(await policy(scenario, culprit, seededRandom(1000 + trial)));
  }
  return results;
}

export interface Summary {
  right: number;
  runs: number;
  setups: number;
  minutes: number;
}

export function summarise(trials: Trial[]): Summary {
  const mean = (value: (trial: Trial) => number) =>
    trials.reduce((total, trial) => total + value(trial), 0) / trials.length;
  return {
    right: mean((trial) => Number(trial.right)),
    runs: mean((trial) => trial.runs),
    setups: mean((trial) => trial.setups),
    minutes: mean((trial) => trial.minutes),
  };
}
