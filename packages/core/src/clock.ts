// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one source of time for the core. Tests replace it with a FakeClock, so
// expiries (pushed requests, codes, flows, blocks) can be crossed without waiting.

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** NumericDate: whole seconds since the epoch. */
export function seconds(clock: Clock): number {
  return Math.floor(clock.now() / 1000);
}

/** A clock that moves only when told to. */
export class FakeClock implements Clock {
  constructor(private t: number) {}
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
  set(ms: number): void {
    this.t = ms;
  }
}
