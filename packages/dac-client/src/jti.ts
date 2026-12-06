// SPDX-License-Identifier: MIT
//
// Replay protection for answers (DAC 5.6: the app MUST reject an answer whose
// `jti` it has seen).

import { SKEW_SECONDS } from './sign';

/**
 * Remembers answer `jti`s. `seenBefore` must check and remember in one atomic
 * step: two concurrent calls with the same `jti` may not both get `false`.
 * Keep each `jti` at least until `exp` + 30 s (the skew an answer is still
 * accepted within). With several app instances, back it with shared storage,
 * for example Redis `SET <prefix><jti> 1 NX EXAT <exp + 30>` (seen before when
 * the reply is nil).
 */
export interface JtiStore {
  seenBefore(jti: string, exp: number): Promise<boolean>;
}

/** A `JtiStore` in process memory, for a single app instance and for tests. */
export class MemoryJtiStore implements JtiStore {
  readonly #until = new Map<string, number>();
  readonly #now: () => number;

  /** `now` returns NumericDate seconds; defaults to the system clock. */
  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async seenBefore(jti: string, exp: number): Promise<boolean> {
    const now = this.#now();
    // Entries arrive roughly in expiry order; drop the expired head.
    for (const [key, until] of this.#until) {
      if (until > now) break;
      this.#until.delete(key);
    }
    const until = this.#until.get(jti);
    if (until !== undefined && until > now) return true;
    this.#until.delete(jti);
    this.#until.set(jti, exp + SKEW_SECONDS);
    return false;
  }

  /** Number of remembered `jti`s (for tests and metrics). */
  get size(): number {
    return this.#until.size;
  }
}
