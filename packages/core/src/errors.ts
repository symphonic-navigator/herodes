// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Errors of the core. Messages are static: they never carry a value from the
// configuration, a request, an identifier or a code (zero logging, S7).

/** The configuration cannot be used; the server refuses to start. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** A DAC message that must be refused with `invalid_request`. One class, no detail (DAC 5.1). */
export class InvalidRequest extends Error {
  override name = 'InvalidRequest';
  constructor() {
    super('invalid request');
  }
}

/** The derivation semaphore and its queue are full (spec 4.2). */
export class Busy extends Error {
  override name = 'Busy';
  constructor() {
    super('busy');
  }
}

/** A rate limit is exceeded (spec 5.1): `429 {"error":"slow_down"}` (DAC 8). */
export class SlowDown extends Error {
  override name = 'SlowDown';
  constructor() {
    super('slow down');
  }
}
