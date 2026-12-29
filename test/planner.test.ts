import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { type Belief, believe, createModel, type Model } from '../src/model.ts';
import { createPlanner } from '../src/planner.ts';

const VISITS = [1, 4, 16, 64, 256];
const NONE: ReadonlySet<number> = new Set();

test('picks the visit with the most information per second, as computed by brute force', () => {
  const evidence = fc
    .array(fc.record({ passes: fc.nat(20), failures: fc.nat(3) }), { minLength: 2, maxLength: 7 })
    .map((seen) => ({ passes: seen.map((s) => s.passes), failures: seen.map((s) => s.failures) }));
  fc.assert(
    fc.property(
      fc.constantFrom(0, 0.02).map(createModel),
      evidence,
      fc.uniqueArray(fc.nat(6), { maxLength: 3 }),
      fc.uniqueArray(fc.nat(6), { maxLength: 3 }),
      fc.integer({ min: 0, max: 200 }),
      (model, seen, ready, skipped, setup) => {
        const belief = believe(model, seen);
        const setupSeconds = (commit: number) => (ready.includes(commit) ? 0 : setup);
        const untestable = new Set(skipped);
        const choice = createPlanner(model)(belief, { setupSeconds, runSeconds: 2 }, untestable);

        const scores = seen.passes.map((_, commit) =>
          untestable.has(commit)
            ? 0
            : Math.max(
                ...VISITS.map((length) =>
                  bruteForceScore(model, belief, commit, length, setupSeconds(commit), 2),
                ),
              ),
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
  assert.equal(createPlanner(model)(belief, { setupSeconds: () => 60, runSeconds: 1 }, NONE), 31);
});

test('stays at a commit that is set up until leaving it is worth a setup', () => {
  const model = createModel(0);
  const at = (passes: number, setup: number) => {
    const seen = { passes: [...zeros(64), 7], failures: [...zeros(64), 3] };
    seen.passes[32] = passes;
    const costs = { setupSeconds: (commit: number) => (commit === 32 ? 0 : setup), runSeconds: 1 };
    return createPlanner(model)(believe(model, seen), costs, NONE);
  };
  assert.notEqual(at(3, 0), 32);
  assert.equal(at(3, 60), 32);
  assert.notEqual(at(30, 60), 32);
});

test('has nothing to choose when no testable commit separates the candidates', () => {
  const model = createModel(0);
  const belief = believe(model, { passes: [0, 0, 5], failures: [0, 0, 3] });
  assert.equal(
    createPlanner(model)(belief, { setupSeconds: () => 1, runSeconds: 1 }, new Set([0, 1])),
    undefined,
  );
});

function bruteForceScore(
  { background, rates }: Model,
  { culprit, joint }: Belief,
  commit: number,
  length: number,
  setup: number,
  run: number,
): number {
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
  return bits / (setup + run * runs);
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
