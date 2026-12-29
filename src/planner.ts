import type { Belief, Model } from './model.ts';

export interface Prospects {
  chance(commit: number): number;
  setupSeconds(commit: number): number;
  runSeconds: number;
}

export type Planner = (belief: Belief, prospects: Prospects) => number | undefined;

/** Max runs per visit. A visit ends at the first failure. */
const VISIT_LENGTHS = [1, 8, 64];

const NEGLIGIBLE_BITS = 1e-9;

/** Picks the visit with the most expected information per second, see docs/decisions/0001. */
export function createPlanner({ background, rates }: Model, visitLengths = VISIT_LENGTHS): Planner {
  const visits = visitLengths.map((length) => ({
    quiet: rates.map((rate) => (1 - rate) ** length),
    runs: rates.map((rate) => (1 - (1 - rate) ** length) / rate),
    quietBefore: (1 - background) ** length,
    runsBefore: background > 0 ? (1 - (1 - background) ** length) / background : length,
  }));

  return ({ culprit, joint }, prospects) => {
    const chance = culprit.map((_, commit) => prospects.chance(commit));
    const setupSeconds = culprit.map((_, commit) => prospects.setupSeconds(commit));
    let best: number | undefined;
    let bestBitsPerSecond = 0;
    for (const visit of visits) {
      let flaky = 0;
      let quiet = 0;
      let runs = 0;
      let unexplained = 0;
      let quietHere = 0;
      let runsHere = 0;
      for (let i = 0; i < culprit.length; i++) {
        if (i === 0 || joint[i] !== joint[i - 1]) {
          quietHere = dot(joint[i], visit.quiet);
          runsHere = dot(joint[i], visit.runs);
        }
        flaky += culprit[i];
        quiet += quietHere;
        runs += runsHere;
        if (culprit[i] > 0) unexplained += culprit[i] * entropy(quietHere / culprit[i]);
        if (chance[i] === 0) continue;

        // mutual information: H(seen) - H(seen | culprit)
        const steady = Math.max(0, 1 - flaky);
        const bits =
          entropy(quiet + steady * visit.quietBefore) - unexplained - steady * entropy(visit.quietBefore);
        const seconds = prospects.runSeconds * (runs + steady * visit.runsBefore);
        const bitsPerSecond = (chance[i] * bits) / (setupSeconds[i] + chance[i] * seconds);
        if (bits > NEGLIGIBLE_BITS && bitsPerSecond > bestBitsPerSecond) {
          best = i;
          bestBitsPerSecond = bitsPerSecond;
        }
      }
    }
    return best;
  };
}

function entropy(p: number): number {
  return p <= 0 || p >= 1 ? 0 : -p * Math.log2(p) - (1 - p) * Math.log2(1 - p);
}

function dot(a: number[], b: number[]): number {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}
