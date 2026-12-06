// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Rate limits, spec 5.1 and DAC 8. Fixed-window counters in Redis with TTLs
// and nowhere else. Client addresses, email addresses and app ids reach Redis
// only as HMACs under a random key that exists in this process's memory alone
// and rotates every UTC day (afuera's rule): a Redis dump shows counts, never
// who was counted, and after a day not even which counts belong together.

import { toBase64Url } from '@herodes/formats';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Redis } from 'ioredis';
import type { RateLimitConfig } from './config/types.js';
import type { Tenant } from './tenant.js';

/** What is counted. Each kind has one limit and one window. */
export type RateKind =
  | 'client'
  | 'client_api'
  | 'start'
  | 'par'
  | 'token'
  | 'lookup'
  | 'code_address'
  | 'code_client'
  | 'paid_client'
  | 'paid_identifier';

export interface RateKey {
  kind: RateKind;
  /** The client address, the `email:` subject or the app id. Never stored as given. */
  value: string;
}

export interface RateRule {
  limit: number;
  windowSeconds: number;
}

/** The table of spec 5.1, with the rows DAC 8 adds for the API. */
export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  clientPerMinute: 60,
  clientApiPerMinute: 1200,
  startPer10Minutes: 10,
  parPerMinute: 600,
  tokenPerMinute: 600,
  lookupPerMinute: 600,
  codesPerAddressPerHour: 3,
  codesPerClientPerHour: 10,
  paidPerClientPerDay: 10,
  paidPerIdentifierPerDay: 3,
};

const DAY_SECONDS = 86_400;

export function rateRules(c: RateLimitConfig): Record<RateKind, RateRule> {
  return {
    client: { limit: c.clientPerMinute, windowSeconds: 60 },
    client_api: { limit: c.clientApiPerMinute, windowSeconds: 60 },
    start: { limit: c.startPer10Minutes, windowSeconds: 600 },
    par: { limit: c.parPerMinute, windowSeconds: 60 },
    token: { limit: c.tokenPerMinute, windowSeconds: 60 },
    lookup: { limit: c.lookupPerMinute, windowSeconds: 60 },
    code_address: { limit: c.codesPerAddressPerHour, windowSeconds: 3600 },
    code_client: { limit: c.codesPerClientPerHour, windowSeconds: 3600 },
    paid_client: { limit: c.paidPerClientPerDay, windowSeconds: DAY_SECONDS },
    paid_identifier: { limit: c.paidPerIdentifierPerDay, windowSeconds: DAY_SECONDS },
  };
}

const DAY = 86_400;
const encoder = new TextEncoder();

export class RateLimiter {
  readonly #redis: Redis;
  readonly #rules: Record<RateKind, RateRule>;
  #key: Uint8Array = crypto.getRandomValues(new Uint8Array(32));
  #keyDay = -1;

  constructor(redis: Redis, limits: RateLimitConfig) {
    this.#redis = redis;
    this.#rules = rateRules(limits);
  }

  /** The value as Redis may see it: an HMAC under today's in-memory key. */
  #pseudonym(kind: RateKind, value: string, now: number): string {
    const day = Math.floor(now / DAY);
    if (day !== this.#keyDay) {
      this.#key = crypto.getRandomValues(new Uint8Array(32));
      this.#keyDay = day;
    }
    const mac = hmac(sha256, this.#key, encoder.encode(`${kind}\u0000${value}`));
    return toBase64Url(mac.subarray(0, 16));
  }

  /**
   * Counts one hit and says whether it is within the limit. A hit over the
   * limit is counted too, so hammering does not open the window early.
   */
  async hit(tenant: Tenant, key: RateKey, now: number): Promise<boolean> {
    const rule = this.#rules[key.kind];
    const window = Math.floor(now / rule.windowSeconds);
    const redisKey = `${tenant.prefix}rl:${key.kind}:${this.#pseudonym(key.kind, key.value, now)}:${window}`;
    const res = await this.#redis
      .multi()
      .incr(redisKey)
      .expire(redisKey, rule.windowSeconds + 1)
      .exec();
    const count = Number(res?.[0]?.[1] ?? Number.POSITIVE_INFINITY);
    return count <= rule.limit;
  }
}

/**
 * May a code go to this `email:` subject for this client now? Counts against
 * the client address first, then the address (spec 5.1, S1). Shared by every
 * flow and the deletion page, so the limit holds across them.
 */
export async function codeAllowed(
  limiter: RateLimiter,
  tenant: Tenant,
  subject: string,
  client: string,
  now: number,
): Promise<boolean> {
  if (!(await limiter.hit(tenant, { kind: 'code_client', value: client }, now))) return false;
  return limiter.hit(tenant, { kind: 'code_address', value: subject }, now);
}
