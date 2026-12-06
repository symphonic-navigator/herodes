// SPDX-License-Identifier: MIT
//
// Timing checks of DAC 6 and 7: an endpoint must take the same time whatever
// the outcome. The suite compares means of interleaved runs, so a slow moment
// of the machine hits every outcome alike.

/** Default allowed difference between the fastest and slowest outcome, in ms. */
export const DEFAULT_TIMING_TOLERANCE_MS = 100;

/** Runs `fn` and returns its result with the time it took in milliseconds. */
export async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const t = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t };
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/** Difference between the largest and the smallest value. */
export function spread(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}

/**
 * Runs each of `outcomes` `runs` times, interleaved, and returns the mean time
 * per outcome in the order given.
 */
export async function interleavedMeans(
  outcomes: ReadonlyArray<() => Promise<unknown>>,
  runs: number,
): Promise<number[]> {
  const times: number[][] = outcomes.map(() => []);
  for (let i = 0; i < runs; i++) {
    for (const [j, fn] of outcomes.entries()) {
      times[j]?.push((await timed(fn)).ms);
    }
  }
  return times.map(mean);
}
