// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The latency floor (afuera's, DAC 7, spec 3.2): a response leaves no earlier
// than `floorMs` plus random jitter after the request arrived, whatever path
// produced it, so its timing says nothing about the outcome.

function randomInt(maxInclusive: number): number {
  if (maxInclusive <= 0) return 0;
  return (crypto.getRandomValues(new Uint32Array(1))[0] as number) % (maxInclusive + 1);
}

export async function holdUntil(
  startedAt: number,
  floorMs: number,
  jitterMs: number,
): Promise<void> {
  const wait = floorMs + randomInt(jitterMs) - (performance.now() - startedAt);
  if (wait > 0) await Bun.sleep(wait);
}

/** Runs `handler` and holds its response (or its error) until the floor has passed. */
export async function withFloor<T>(
  floorMs: number,
  jitterMs: number,
  handler: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  try {
    return await handler();
  } finally {
    await holdUntil(startedAt, floorMs, jitterMs);
  }
}
