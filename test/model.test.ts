import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { believe, createModel, type Evidence, type Model } from '../src/model.ts';

const COMMITS = 8;
const model = fc.constantFrom(0, 0.01, 0.2).map(createModel);
const commit = fc.nat(COMMITS - 1);
const run = fc.record({ commit, failed: fc.boolean() });
const runs = fc.array(run, { maxLength: 40 });

test('probabilities sum to one', async () => {
  await fc.assert(
    fc.property(model, runs, (m, seen) => {
      assertClose([sum(believe(m, count(seen)).culprit)], [1]);
    }),
  );
});

test('equals Bayes rule applied one run at a time, in any order', async () => {
  const twoOrders = runs.chain((seen) =>
    fc.tuple(fc.constant(seen), fc.shuffledSubarray(seen, { minLength: seen.length })),
  );
  await fc.assert(
    fc.property(model, twoOrders, (m, [seen, shuffled]) => {
      const { culprit } = believe(m, count(seen));
      assertClose(culprit, oneRunAtATime(m, seen));
      assertClose(culprit, oneRunAtATime(m, shuffled));
    }),
  );
});

test('a failure never makes a later culprit more likely, and rules it out without a background rate', async () => {
  await fc.assert(
    fc.property(model, runs, commit, (m, seen, at) => {
      const before = later(m, seen, at);
      const after = later(m, [...seen, { commit: at, failed: true }], at);
      assert.ok(after <= before + 1e-12, `${after} > ${before}`);
      if (m.background === 0) assert.equal(after, 0);
    }),
  );
});

test('a pass never makes a later culprit less likely', async () => {
  await fc.assert(
    fc.property(model, runs, commit, (m, seen, at) => {
      const before = later(m, seen, at);
      const after = later(m, [...seen, { commit: at, failed: false }], at);
      assert.ok(after >= before - 1e-12, `${after} < ${before}`);
    }),
  );
});

test('stays finite after thousands of runs', () => {
  const { culprit } = believe(createModel(0), { passes: [0, 90_000, 0, 50_000], failures: [0, 0, 0, 8_000] });
  assertClose(culprit, [0, 0, 0.5, 0.5]);
});

type Run = { commit: number; failed: boolean };

function count(seen: Run[]): Evidence {
  const passes = Array<number>(COMMITS).fill(0);
  const failures = Array<number>(COMMITS).fill(0);
  for (const { commit, failed } of seen) (failed ? failures : passes)[commit]++;
  return { passes, failures };
}

function later(m: Model, seen: Run[], at: number): number {
  return sum(believe(m, count(seen)).culprit.slice(at + 1));
}

function oneRunAtATime({ background, rates }: Model, seen: Run[]): number[] {
  let weights = Array.from({ length: COMMITS }, () => rates.map(() => 1));
  for (const { commit, failed } of seen) {
    weights = weights.map((row, k) =>
      row.map((weight, j) => {
        const failure = commit >= k ? rates[j] : background;
        return weight * (failed ? failure : 1 - failure);
      }),
    );
    const total = sum(weights.map(sum));
    weights = weights.map((row) => row.map((weight) => weight / total));
  }
  const total = sum(weights.map(sum));
  return weights.map((row) => sum(row) / total);
}

function sum(values: number[]): number {
  return values.reduce((total, x) => total + x, 0);
}

function assertClose(actual: number[], expected: number[]): void {
  assert.equal(actual.length, expected.length);
  actual.forEach((x, i) => {
    assert.ok(Math.abs(x - expected[i]) < 1e-9, `at ${i}: ${x} is not ${expected[i]}`);
  });
}
