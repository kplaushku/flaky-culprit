import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type History, seededRandom, simulatedLab } from '../bench/simulated-lab.ts';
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

test('stops when the bad commit cannot be tested', async () => {
  const result = await searchHistory({ untestable: [COMMITS - 1] });
  assert.equal(result.status, 'untestable');
  assert.equal(result.runs, 0);
});

test('stops at the run limit and still ranks the candidates', async () => {
  const result = await searchHistory({ rate: 0.3 }, { maxRuns: 25 });
  assert.equal(result.status, 'undecided');
  assert.equal(result.runs, 25);
  assert.ok(result.leader.probability > 1 / COMMITS && result.leader.probability < 0.95);
});

test('keeps three commits set up at most and does not set one up while it is there', async () => {
  const lab = simulatedLab({ culprit: 60, rate: 0.2, setupSeconds: 1, runSeconds: 1 }, seededRandom(2));
  const ready = new Set<number>();
  let most = 0;
  let returned = 0;
  let previous = -1;
  const watched: Lab = {
    async setUp(commit) {
      assert.ok(!ready.has(commit), `${commit} was set up already`);
      ready.add(commit);
      most = Math.max(most, ready.size);
      previous = commit;
      return lab.setUp(commit);
    },
    async run(commit) {
      assert.ok(ready.has(commit), `${commit} is not set up`);
      if (commit !== previous) returned++;
      previous = commit;
      return lab.run(commit);
    },
    async discard(commit) {
      assert.ok(ready.delete(commit), `${commit} was not there`);
    },
  };
  await search(COMMITS, watched, DEFAULTS);
  assert.equal(most, 3);
  assert.ok(returned > 0, 'never went back to a commit that was still set up');
});
