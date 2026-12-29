import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { DEFAULTS } from '../src/search.ts';
import {
  bisect,
  COMMITS,
  flakyCulprit,
  LEVELS,
  POLICIES,
  type Policy,
  RUN_SECONDS,
  runTrials,
  type Scenario,
  type Summary,
  summarise,
} from './policies.ts';

type PolicyName = keyof typeof POLICIES;

interface Table {
  title: string;
  columns: string[];
  scenarios: Scenario[];
  policies: PolicyName[];
}

interface Task {
  measure: PolicyName | 'calibration';
  scenario: Scenario;
}
type Calibration = { share: number; stated: number; right: number }[];

const TRIALS = Number(process.argv[2] ?? 1000);
const RATES = [0.5, 0.2, 0.1, 0.05];
const BACKGROUNDS = [0, 0.001, 0.005, 0.01];

const oneIn = (rate: number) => (rate === 0 ? 'never' : `1 in ${1 / rate}`);
const byRate = (setupSeconds: number, rates = RATES) => ({
  title: `Setup ${setupSeconds} s`,
  columns: rates.map((rate) => `fails ${oneIn(rate)}`),
  scenarios: rates.map((rate) => ({ rate, setupSeconds })),
});

const TABLES: Table[] = [
  ...[50, 5, 300].map((setupSeconds) => ({
    ...byRate(setupSeconds),
    policies: [
      'git bisect',
      'bisect, 10 runs per step',
      'bisect, 100 runs per step',
      'bisect, N from the measured rate',
      'information per run',
      'information per second, single runs',
      'flaky-culprit',
    ] satisfies PolicyName[],
  })),
  {
    title: 'Setup 50 s, fails 1 in 10',
    columns: BACKGROUNDS.map((background) => `before: ${oneIn(background)}`),
    scenarios: BACKGROUNDS.map((background) => ({ rate: 0.1, setupSeconds: 50, background })),
    policies: [
      'bisect, N from the measured rate',
      'flaky-culprit --background 0',
      'flaky-culprit',
      'flaky-culprit --background 0.01',
    ],
  },
  {
    ...byRate(50, [0.2, 0.1]),
    policies: [
      'flaky-culprit, 1 worktree',
      'flaky-culprit, 2 worktrees',
      'flaky-culprit',
      'flaky-culprit, a worktree per commit',
      'information per run, a worktree each',
    ],
  },
];

if (isMainThread) await main();
else parentPort?.postMessage(await measure(workerData));

async function measure({ measure, scenario }: Task): Promise<Summary | Calibration> {
  if (measure !== 'calibration') return average(POLICIES[measure], scenario);
  const trials = await runTrials(flakyCulprit({ confidence: Math.max(...LEVELS) }), scenario, TRIALS);
  return LEVELS.map((_, i) => {
    const reached = trials.flatMap((trial) => trial.reached.slice(i, i + 1));
    return {
      share: reached.length / TRIALS,
      stated: mean(reached.map((r) => r.stated)),
      right: mean(reached.map((r) => Number(r.right))),
    };
  });
}

async function main(): Promise<void> {
  const start = performance.now();
  console.log(
    `${COMMITS} commits after the good one, the culprit is any of them. A run takes ${RUN_SECONDS} s.`,
  );
  console.log(`Every number is an average over ${TRIALS} simulated searches.`);

  const calibrated = byRate(50, [...RATES, 0.02]);
  const results = await inThreads([
    ...TABLES.flatMap(({ policies, scenarios }) =>
      policies.flatMap((policy) => scenarios.map((scenario) => ({ measure: policy, scenario }))),
    ),
    ...calibrated.scenarios.map((scenario) => ({ measure: 'calibration' as const, scenario })),
  ]);

  for (const { title, columns, scenarios, policies } of TABLES) {
    const rows = policies.map((name) => ({
      name: name as string,
      cells: scenarios.map((scenario) => results.get(key({ measure: name, scenario })) as Summary),
    }));
    const informed = policies.indexOf('information per run');
    if (informed > 0) {
      const ours = rows[rows.length - 1].cells;
      const cells = await Promise.all(scenarios.map((scenario, i) => bestBisect(scenario, ours[i].right)));
      rows.splice(informed, 0, { name: 'bisect, best N in hindsight', cells });
    }
    print(title, columns, 'right    min', rows, (c) => percent(c.right) + c.minutes.toFixed(1).padStart(7));
    if (title === 'Setup 50 s' && informed > 0) {
      print(title, columns, 'runs setups', rows, (c) => c.runs.toFixed(0) + c.setups.toFixed(1).padStart(7));
    }
  }

  const levels = calibrated.scenarios.map(
    (scenario) => results.get(key({ measure: 'calibration', scenario })) as Calibration,
  );
  console.log('\nHow often the most likely commit is the culprit when it first reaches a probability');
  const line = (label: string, stated: string, cells: string[]) =>
    console.log(label.padEnd(12) + stated.padStart(8) + cells.map((cell) => cell.padStart(16)).join(''));
  line('at least', 'average', calibrated.columns);
  for (const [i, level] of LEVELS.entries()) {
    const reached = levels.map((rate) => rate[i]).filter(({ share }) => share > 0);
    const right = levels.map((rate) => percent(rate[i].right));
    line(percent(level), percent(mean(reached.map(({ stated }) => stated))), right);
  }
  console.log(`Searches that get to ${percent(DEFAULTS.confidence)} within ${DEFAULTS.maxRuns} runs`);
  const usual = LEVELS.indexOf(DEFAULTS.confidence);
  line(
    '',
    '',
    levels.map((rate) => percent(rate[usual].share)),
  );
  console.log(`\n${((performance.now() - start) / 1000).toFixed(0)} s in ${availableParallelism()} threads`);
}

function print(
  title: string,
  columns: string[],
  units: string,
  rows: { name: string; cells: Summary[] }[],
  show: (cell: Summary) => string,
): void {
  const width = Math.max(14, ...columns.map((column) => column.length)) + 2;
  const line = (label: string, cells: string[]) =>
    console.log(label.padEnd(36) + cells.map((cell) => cell.padStart(width)).join(''));
  console.log();
  line(title, columns);
  line('', Array(columns.length).fill(units));
  for (const { name, cells } of rows) line(name, cells.map(show));
}

async function average(policy: Policy, scenario: Scenario): Promise<Summary> {
  return summarise(await runTrials(policy, scenario, TRIALS));
}

async function bestBisect(scenario: Scenario, accuracy: number): Promise<Summary> {
  for (let perStep = 1; ; perStep++) {
    const summary = await average(
      bisect(() => ({ perStep })),
      scenario,
    );
    if (summary.right >= accuracy) return summary;
  }
}

async function inThreads(tasks: Task[]): Promise<Map<string, unknown>> {
  const waiting = new Map(tasks.map((task) => [key(task), task]));
  const results = new Map<string, unknown>();
  const work = async () => {
    for (const [name, task] of waiting) {
      waiting.delete(name);
      const result = new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { argv: [String(TRIALS)], workerData: task });
        worker.once('message', resolve).once('error', reject);
      });
      results.set(name, await result);
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, work));
  return results;
}

function key(task: Task): string {
  return JSON.stringify([task.measure, task.scenario]);
}

function mean(values: number[]): number {
  return values.reduce((sum, x) => sum + x, 0) / values.length;
}

function percent(x: number): string {
  return Number.isNaN(x) ? '-' : `${(100 * x).toFixed(1)}%`;
}
