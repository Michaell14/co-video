/**
 * What a piece of the engine's work costs, for the tests that hold it to a budget.
 *
 * Milliseconds by the clock will not do: the clock counts whatever else the machine is doing, and a
 * test that gates on it fails on a busy machine. The processor time of the test's own process
 * leaves other processes out, but it is no steady measure either: on a shared machine the same
 * loop over the same arrays has been measured to take twice as long in one second as in the next,
 * and at times three times as long. A loop of known size slows down with the work, though. So the
 * work is run between two runs of such a loop, the reference, and its cost is given in what the
 * reference gets through in the same processor time.
 *
 * Processor time is `process.cpuUsage()`, which counts every thread of the process. Vitest runs
 * each test file in a process of its own (its default pool, `forks`) and the tests of a file one
 * after the other, so what is counted is the measured code and what V8 does for it. With
 * `--pool=threads` the files share one process and the figure takes in the other files' work:
 * these measures are not for that pool.
 */

const TAPS = 256;
const ROWS = 64;
/** Samples of the source the reference moves on for each output. */
const STEP = 10;
/** Outputs of one run of the reference: a third of a second of stereo at 48 kHz. */
const OUTPUTS = 16000;
/** Samples of each channel one run reads: more than the cache nearest the processor holds. */
const LENGTH = OUTPUTS * STEP + TAPS;
/** Runs of the reference before the first that is counted. */
const SETTLING = 12;

interface Tables {
  left: Float32Array;
  right: Float32Array;
  coef: Float64Array;
  delta: Float64Array;
}
let tables: Tables | undefined;
let settled = false;
/** Keeps the sums of the reference in use, so that no compiler drops the loop that makes them. */
let sums = 0;

function make(): Tables {
  const left = new Float32Array(LENGTH);
  const right = new Float32Array(LENGTH);
  for (let i = 0; i < LENGTH; i++) {
    left[i] = Math.sin(i * 0.37);
    right[i] = Math.cos(i * 0.21);
  }
  const coef = new Float64Array(TAPS * ROWS);
  const delta = new Float64Array(TAPS * ROWS);
  for (let i = 0; i < TAPS * ROWS; i++) {
    coef[i] = Math.cos(i * 0.01) / TAPS;
    delta[i] = Math.sin(i * 0.02) / TAPS / ROWS;
  }
  return { left, right, coef, delta };
}

/**
 * One run of the reference: a third of a second of stereo, each sample the sum of 256 samples of
 * its channel times weights that are read from one of 64 rows of a table and eased towards the
 * next row, ten samples of the source on for every output. These are the sums the reader of
 * sped-up sound makes, on numbers that mean nothing, and nothing in `src` has a part in them.
 */
function reference(): number {
  const { left, right, coef, delta } = (tables ??= make());
  const w = 0.37;
  let sum = 0;
  for (let n = 0; n < OUTPUTS; n++) {
    const start = n * STEP;
    const row = (n & (ROWS - 1)) * TAPS;
    let l = 0;
    let r = 0;
    for (let t = 0; t < TAPS; t++) {
      const weight = coef[row + t] + w * delta[row + t];
      l += left[start + t] * weight;
      r += right[start + t] * weight;
    }
    sum += l + r;
  }
  return sum;
}

/** Processor time this process uses while `work` runs, in microseconds. */
function processorTime(work: () => void): number {
  const before = process.cpuUsage();
  work();
  const used = process.cpuUsage(before);
  return used.user + used.system;
}

/** How often `costOf` runs the work it measures. */
export const ROUNDS = 7;

/**
 * The cost of `work`, in seconds of stereo at 48 kHz that the reference gets through in the same
 * processor time. `work` is run seven times and is told which round it is. Each run lies between
 * two runs of the reference and is set against the mean of the two. The cost is the third lowest
 * of the seven: what gets in the way of a run makes it slower (memory that is not in the cache
 * yet, a collection of garbage), so the lower rounds are the truer ones, and the lowest may be one
 * whose runs of the reference were held up themselves.
 */
export function costOf(work: (round: number) => void): number {
  const run = (): void => void (sums += reference());
  // The reference takes a few runs to reach the speed it then keeps.
  if (!settled) {
    for (let i = 0; i < SETTLING; i++) run();
    settled = true;
  }
  let before = processorTime(run);
  const ratios: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const took = processorTime(() => work(round));
    const after = processorTime(run);
    ratios.push((2 * took) / (before + after));
    before = after;
  }
  ratios.sort((a, b) => a - b);
  return (ratios[2] * OUTPUTS) / 48000;
}
