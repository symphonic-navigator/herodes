// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The process-wide derivation semaphore (spec 4.2, M5): at most `limit`
// Argon2id runs at once, at most `queue` waiting; beyond that, Busy.

import { Busy } from './errors.js';

export class Semaphore {
  #active = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(
    readonly limit = 2,
    readonly queue = 16,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#active >= this.limit) {
      if (this.#waiting.length >= this.queue) throw new Busy();
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.#waiting.shift();
      // The slot passes straight to the next waiter, so #active stays the same.
      if (next) next();
      else this.#active--;
    }
  }

  get active(): number {
    return this.#active;
  }
}
