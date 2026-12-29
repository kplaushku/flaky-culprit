import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type History, seededRandom, simulatedLab } from '../bench/simulated-lab.ts';
import { createModel } from '../src/model.ts';
import { createPlanner, type Planner } from '../src/planner.ts';
import { DEFAULTS, type Lab, type Options, search } from '../src/search.ts';

const COMMITS = 101;

function searchHistory(history: Partial<History>, options: Partial<Options> = {}) {
  const lab = simulatedLab(
    { culprit: 60, rate: 0.3, setupSeconds: 50, runSeconds: 5, ...history },
    seededRandom(1),
  );
  return search(COMMITS, lab, { ...DEFAULTS, ...options });
}

test('finds the commit that made a test fail three times in ten', async () => {
  const result = await searchHistory({ rate: 0.3 });
  assert.equal(result.status, 'found');
  assert.deepEqual([result.leader.first, result.leader.last], [60, 60]);
  assert.ok(result.leader.probability >= 0.95);
  assert.ok(result.evidence.passes[59] > 5, 'the commit before the culprit has to pass many times');
  assert.ok(result.failureRate > 0.15 && result.failureRate < 0.45, `estimated ${result.failureRate}`);
});

test('recovers from one failure that has nothing to do with the culprit', async () => {
  const withOneUnluckyRun = (options: Partial<Options>) => {
    const lab = simulatedLab({ culprit: 60, rate: 0.3, setupSeconds: 50, runSeconds: 5 }, seededRandom(1));
    let unlucky = true;
    const run: Lab['run'] = async (commit) => {
      const result = await lab.run(commit);
      if (commit >= 60 || !unlucky) return result;
      unlucky = false;
      return { ...result, outcome: 'fail' };
    };
    return search(COMMITS, { ...lab, run }, { ...DEFAULTS, ...options });
  };
  assert.equal((await withOneUnluckyRun({})).leader.last, 60);
  assert.ok((await withOneUnluckyRun({ background: 0 })).leader.last < 60, 'the default would not matter');
});

test('needs about as many setups as git bisect when the test always fails', async () => {
  const result = await searchHistory({ rate: 1 });
  assert.equal(result.leader.first, 60);
  assert.ok(result.setups <= Math.ceil(Math.log2(COMMITS)) + 2, `${result.setups} setups`);
  assert.ok(result.runs <= 20, `${result.runs} runs`);
});

test('says when the good commit was flaky already', async () => {
  const result = await searchHistory({ culprit: 0 });
  assert.equal(result.status, 'flaky-before');
  assert.ok(result.evidence.failures[0] > 0);
});

test('gives up early on a failure that does not show up at the bad commit', async () => {
  const result = await searchHistory({ rate: 0 });
  assert.equal(result.status, 'not-reproduced');
  assert.equal(result.runs, 200);
  assert.equal(result.evidence.passes[COMMITS - 1], 200);
});

test('names a range when the commits inside it cannot be tested', async () => {
  const result = await searchHistory({ culprit: 42, untestable: [40, 41, 42, 43] });
  assert.equal(result.status, 'narrowed');
  assert.deepEqual([result.leader.first, result.leader.last], [40, 44]);
});

test('walks around a stretch of broken commits without setting up each of them', async () => {
  const untestable = Array.from({ length: 20 }, (_, i) => 40 + i);
  const result = await searchHistory({ culprit: 75, untestable });
  assert.equal(result.leader.last, 75);
  assert.ok(
    result.untestable.size > 0 && result.untestable.size <= 5,
    `tried ${result.untestable.size} of 20`,
  );
});

test('stops when the bad commit cannot be tested', async () => {
  const result = await searchHistory({ untestable: [COMMITS - 1] });
  assert.equal(result.status, 'untestable');
  assert.equal(result.runs, 0);
});

test('goes on when the bad commit was tested before and cannot be set up again', async () => {
  const lab = simulatedLab({ culprit: 60, rate: 0.3, setupSeconds: 50, runSeconds: 5 }, seededRandom(1));
  const bad = COMMITS - 1;
  let setUps = 0;
  const setUp: Lab['setUp'] = async (commit) => ({ ok: commit !== bad || setUps++ === 0, seconds: 50 });
  const detour = [20, 40, 70, bad];
  const choose = createPlanner(createModel(DEFAULTS.background));
  const planner: Planner = (...args) => detour.shift() ?? choose(...args);
  const result = await search(COMMITS, { ...lab, setUp }, { ...DEFAULTS, planner });
  assert.equal(setUps, 2);
  assert.equal(result.status, 'found');
  assert.equal(result.leader.last, 60);
});

test('stops at the run limit and still ranks the candidates', async () => {
  const result = await searchHistory({ rate: 0.3 }, { maxRuns: 25 });
  assert.equal(result.status, 'undecided');
  assert.equal(result.runs, 25);
  assert.ok(result.leader.probability > 1 / COMMITS && result.leader.probability < 0.95);
});

test('keeps the three commits that it used last set up, and goes back to them for free', async () => {
  const lab = simulatedLab({ culprit: 60, rate: 0.2, setupSeconds: 1, runSeconds: 1 }, seededRandom(2));
  /** Least recently used first. */
  let ready: number[] = [];
  let returned = 0;
  const watched: Lab = {
    async setUp(commit) {
      assert.ok(!ready.includes(commit), `${commit} was set up already`);
      ready.push(commit);
      assert.ok(ready.length <= 3, `${ready} are set up`);
      return lab.setUp(commit);
    },
    async run(commit) {
      assert.ok(ready.includes(commit), `${commit} is not set up`);
      if (commit !== ready[ready.length - 1]) returned++;
      ready = [...ready.filter((other) => other !== commit), commit];
      return lab.run(commit);
    },
    async discard(commit) {
      assert.equal(commit, ready.shift(), 'gave up a worktree that it used more recently');
    },
  };
  await search(COMMITS, watched, DEFAULTS);
  assert.ok(returned > 0, 'never went back to a commit that was still set up');
});
