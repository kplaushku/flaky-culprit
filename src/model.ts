/** Runs fail with an unknown rate from the culprit on, and with the background rate before. */
export interface Model {
  background: number;
  rates: number[];
}

/** Index 0 is the good commit, the last one is the bad commit. */
export interface Evidence {
  passes: number[];
  failures: number[];
}

export interface Belief {
  /** Probability of each commit. Index 0: flaky before the range. */
  culprit: number[];
  /** The same, split by failure rate. */
  joint: number[][];
}

const LOWEST_RATE = 0.005;
const RATE_COUNT = 40;

export function createModel(background: number): Model {
  const rates = Array.from({ length: RATE_COUNT }, (_, j) => LOWEST_RATE ** (1 - j / (RATE_COUNT - 1)));
  return { background, rates: rates.filter((rate) => rate > background) };
}

/** Posterior with a uniform prior over the commits. */
export function believe({ background, rates }: Model, { passes, failures }: Evidence): Belief {
  let passesBefore = sum(passes);
  let failuresBefore = sum(failures);
  let passesSince = 0;
  let failuresSince = 0;
  const logRows: number[][] = [];
  const rowOf = new Array<number>(passes.length);
  for (let k = passes.length - 1; k >= 0; k--) {
    if (logRows.length === 0 || passes[k] + failures[k] > 0) {
      passesSince += passes[k];
      failuresSince += failures[k];
      passesBefore -= passes[k];
      failuresBefore -= failures[k];
      const before = logPower(1 - background, passesBefore) + logPower(background, failuresBefore);
      logRows.push(
        rates.map((rate) => before + logPower(1 - rate, passesSince) + logPower(rate, failuresSince)),
      );
    }
    rowOf[k] = logRows.length - 1;
  }

  // avoids underflow with thousands of runs
  const largest = Math.max(...logRows.map((row) => Math.max(...row)));
  const rows = logRows.map((row) => row.map((x) => Math.exp(x - largest)));
  const weights = rows.map(sum);
  const total = sum(rowOf.map((r) => weights[r]));
  const shares = rows.map((row) => row.map((x) => x / total));
  return { culprit: rowOf.map((r) => weights[r] / total), joint: rowOf.map((r) => shares[r]) };
}

function logPower(base: number, exponent: number): number {
  return exponent === 0 ? 0 : exponent * Math.log(base);
}

function sum(values: number[]): number {
  return values.reduce((acc, x) => acc + x, 0);
}
