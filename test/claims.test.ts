import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POLICIES, runTrials, type Scenario, summarise } from '../bench/policies.ts';

const SEARCHES = 200;

async function measure(policy: keyof typeof POLICIES, scenario: Scenario) {
  return summarise(await runTrials(POLICIES[policy], scenario, SEARCHES));
}

test('is right about as often as it says, at every failure rate', async () => {
  for (const rate of [0.5, 0.2, 0.1, 0.05]) {
    const { right } = await measure('flaky-culprit', { rate, setupSeconds: 50 });
    assert.ok(right >= 0.92, `right ${right} of the time when the test fails ${rate} of the time`);
  }
});

test('takes less time than a bisection that has to measure the failure rate first', async () => {
  const scenario = { rate: 0.1, setupSeconds: 50 };
  const bisect = await measure('bisect, N from the measured rate', scenario);
  const ours = await measure('flaky-culprit', scenario);
  assert.ok(ours.right >= bisect.right, `right ${ours.right}, bisect ${bisect.right}`);
  assert.ok(ours.minutes < 0.9 * bisect.minutes, `${ours.minutes} minutes, bisect ${bisect.minutes}`);
});

test('takes less than half the time of choosing by information per run when setups are slow', async () => {
  const scenario = { rate: 0.1, setupSeconds: 50 };
  const perRun = await measure('information per run', scenario);
  const ours = await measure('flaky-culprit', scenario);
  assert.ok(ours.right >= 0.92 && perRun.right >= 0.92);
  assert.ok(ours.minutes < 0.5 * perRun.minutes, `${ours.minutes} minutes, per run ${perRun.minutes}`);
});

test('survives unrelated failures that settle the search when none are expected', async () => {
  const scenario = { rate: 0.2, setupSeconds: 50, background: 0.005 };
  const naive = await measure('flaky-culprit --background 0', scenario);
  const ours = await measure('flaky-culprit', scenario);
  assert.ok(
    ours.right >= 0.9 && naive.right <= 0.75,
    `right ${ours.right}, without background ${naive.right}`,
  );
});
