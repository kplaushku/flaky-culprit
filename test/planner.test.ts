import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { type Belief, believe, createModel, type Model } from '../src/model.ts';
import { createPlanner, type Prospects } from '../src/planner.ts';

const VISITS = [1, 8, 64];
const testable = () => 1;

test('picks the visit with the most information per second, as computed by brute force', async () => {
  const evidence = fc
    .array(fc.record({ passes: fc.nat(20), failures: fc.nat(3) }), { minLength: 2, maxLength: 7 })
    .map((seen) => ({ passes: seen.map((s) => s.passes), failures: seen.map((s) => s.failures) }));
  const perCommit = <T>(value: fc.Arbitrary<T>) => fc.array(value, { minLength: 7, maxLength: 7 });
  await fc.assert(
    fc.property(
      fc.constantFrom(0, 0.02).map(createModel),
      evidence,
      perCommit(fc.constantFrom(0, 0.5, 1)),
      perCommit(fc.constantFrom(0, 3, 200)),
      (model, seen, chances, setups) => {
        const belief = believe(model, seen);
        const prospects = {
          chance: (commit: number) => chances[commit],
          setupSeconds: (commit: number) => setups[commit],
          runSeconds: 2,
        };
        const choice = createPlanner(model)(belief, prospects);

        const scores = seen.passes.map((_, commit) =>
          Math.max(...VISITS.map((length) => bruteForceScore(model, belief, commit, length, prospects))),
        );
        const best = Math.max(...scores);
        if (choice === undefined) assert.ok(best < 1e-8, `nothing chosen, but one visit scores ${best}`);
        else assert.ok(scores[choice] > best - 1e-9, `chose ${choice} among ${scores}`);
      },
    ),
  );
});

test('halves the range when the test always fails', () => {
  const model = createModel(0);
  const belief = believe(model, { passes: zeros(64), failures: [...zeros(63), 40] });
  const prospects = { chance: testable, setupSeconds: () => 60, runSeconds: 1 };
  assert.equal(createPlanner(model)(belief, prospects), 31);
});

test('stays at a commit that is set up until leaving it is worth a setup', () => {
  const model = createModel(0);
  const at = (passes: number, setup: number) => {
    const seen = { passes: [...zeros(64), 7], failures: [...zeros(64), 3] };
    seen.passes[32] = passes;
    const setupSeconds = (commit: number) => (commit === 32 ? 0 : setup);
    return createPlanner(model)(believe(model, seen), { chance: testable, setupSeconds, runSeconds: 1 });
  };
  assert.notEqual(at(3, 0), 32);
  assert.equal(at(3, 60), 32);
  assert.notEqual(at(30, 60), 32);
});

test('has nothing to choose when no testable commit separates the candidates', () => {
  const model = createModel(0);
  const belief = believe(model, { passes: [0, 0, 5], failures: [0, 0, 3] });
  const prospects = {
    chance: (commit: number) => Number(commit === 2),
    setupSeconds: () => 1,
    runSeconds: 1,
  };
  assert.equal(createPlanner(model)(belief, prospects), undefined);
});

function bruteForceScore(
  { background, rates }: Model,
  { culprit, joint }: Belief,
  commit: number,
  length: number,
  { chance, setupSeconds, runSeconds }: Prospects,
): number {
  if (chance(commit) === 0) return 0;
  const quiet = culprit.map(() => 0);
  const loud = culprit.map(() => 0);
  let runs = 0;
  culprit.forEach((_, k) => {
    rates.forEach((rate, j) => {
      const failure = commit >= k ? rate : background;
      let reaches = joint[k][j];
      for (let r = 0; r < length; r++) {
        runs += reaches;
        loud[k] += reaches * failure;
        reaches *= 1 - failure;
      }
      quiet[k] += reaches;
    });
  });
  const bits = entropy(culprit) - sum(quiet) * entropy(quiet) - sum(loud) * entropy(loud);
  return (chance(commit) * bits) / (setupSeconds(commit) + chance(commit) * runSeconds * runs);
}

function entropy(weights: number[]): number {
  const total = sum(weights);
  return sum(weights.map((w) => (w > 0 ? -(w / total) * Math.log2(w / total) : 0)));
}

function sum(values: number[]): number {
  return values.reduce((total, x) => total + x, 0);
}

function zeros(length: number): number[] {
  return Array(length).fill(0);
}
