import type { Lab } from '../src/search.ts';

export interface History {
  culprit: number;
  rate: number;
  background?: number;
  setupSeconds: number;
  runSeconds: number;
  untestable?: number[];
}

const MOST_CALLS = 20_000;

export function simulatedLab(history: History, random: () => number): Lab {
  const { culprit, rate, background = 0, setupSeconds, runSeconds, untestable = [] } = history;
  let calls = 0;
  const count = () => {
    if (++calls > MOST_CALLS) throw new Error(`The search did not end after ${MOST_CALLS} setups and runs.`);
  };
  return {
    async setUp(commit) {
      count();
      return { ok: !untestable.includes(commit), seconds: setupSeconds };
    },
    async run(commit) {
      count();
      const failed = random() < (commit >= culprit ? rate : background);
      return { outcome: failed ? 'fail' : 'pass', seconds: runSeconds };
    },
    async discard() {},
  };
}

/** mulberry32 */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
