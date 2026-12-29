/** Runs fail with an unknown rate from the culprit on, and with the background rate before. */
export interface Model {
  background: number;
  rates: number[];
  logFail: number[];
  logPass: number[];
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

const LOWEST_RATE = 0.001;
const RATE_COUNT = 50;

export function createModel(background: number): Model {
  // log-spaced, starting below the rates a search can trace, to avoid overconfidence
  const grid = Array.from({ length: RATE_COUNT }, (_, j) => LOWEST_RATE ** (1 - j / (RATE_COUNT - 1)));
  const rates = grid.filter((rate) => rate > background);
  return {
    background,
    rates,
    logFail: rates.map(Math.log),
    logPass: rates.map((rate) => Math.log(1 - rate)),
  };
}

/** Posterior with a uniform prior over the commits. */
export function believe({ background, logFail, logPass }: Model, { passes, failures }: Evidence): Belief {
  let passesBefore = sum(passes);
  let failuresBefore = sum(failures);
  let passesSince = 0;
  let failuresSince = 0;
  const rows: number[][] = [];
  const sizes: number[] = [];
  let largest = -Infinity;
  for (let k = passes.length - 1; k >= 0; k--) {
    if (rows.length === 0 || passes[k] + failures[k] > 0) {
      passesSince += passes[k];
      failuresSince += failures[k];
      passesBefore -= passes[k];
      failuresBefore -= failures[k];
      const before =
        times(passesBefore, Math.log(1 - background)) + times(failuresBefore, Math.log(background));
      const row: number[] = [];
      for (let j = 0; j < logFail.length; j++) {
        row.push(before + times(passesSince, logPass[j]) + times(failuresSince, logFail[j]));
        largest = Math.max(largest, row[j]);
      }
      rows.push(row);
      sizes.push(0);
    }
    sizes[rows.length - 1]++;
  }

  // avoids underflow with thousands of runs
  let total = 0;
  const weights = rows.map((row, r) => {
    let weight = 0;
    for (let j = 0; j < row.length; j++) {
      row[j] = Math.exp(row[j] - largest);
      weight += row[j];
    }
    total += weight * sizes[r];
    return weight;
  });
  const belief: Belief = { culprit: [], joint: [] };
  for (let r = rows.length - 1; r >= 0; r--) {
    for (let j = 0; j < rows[r].length; j++) rows[r][j] /= total;
    for (let commit = 0; commit < sizes[r]; commit++) {
      belief.culprit.push(weights[r] / total);
      belief.joint.push(rows[r]);
    }
  }
  return belief;
}

/** 0 * -Infinity is 0 here. */
function times(count: number, log: number): number {
  return count === 0 ? 0 : count * log;
}

function sum(values: number[]): number {
  return values.reduce((acc, x) => acc + x, 0);
}
