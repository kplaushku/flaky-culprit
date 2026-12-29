import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seededRandom, simulatedLab } from '../bench/simulated-lab.ts';
import { describe } from '../src/output.ts';
import { DEFAULTS, search } from '../src/search.ts';

test('does not round a probability of 99.96% up to certainty', async () => {
  const commits = ['a', 'b', 'c', 'd'].map((short) => ({ hash: short, short, subject: '' }));
  const lab = simulatedLab({ culprit: 2, rate: 1, setupSeconds: 1, runSeconds: 1 }, seededRandom(1));
  const result = await search(commits.length, lab, { ...DEFAULTS, confidence: 0.9996 });
  assert.match(describe(result, commits), /^c made the test flaky, with probability 99\.9%/);
});
