import type { Lab } from '../src/search.ts';

export interface History {
  culprit: number;
  rate: number;
  background?: number;
  setupSeconds: number;
  runSeconds: number;
  untestable?: number[];
}

export function simulatedLab(history: History, random: () => number): Lab {
  const { culprit, rate, background = 0, setupSeconds, runSeconds, untestable = [] } = history;
  return {
    setUp: async (commit) => ({ ok: !untestable.includes(commit), seconds: setupSeconds }),
    run: async (commit) => ({
      outcome: random() < (commit >= culprit ? rate : background) ? 'fail' : 'pass',
      seconds: runSeconds,
    }),
    discard: async () => {},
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
