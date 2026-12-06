// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pushed requests (DAC 5.1, M3) and their consumption at `start` (DAC 5.2).
// The `request_uri` is `urn:dac:request:` and 32 random bytes in base64url;
// those bytes name and seal the Redis entry (sealed.ts), single use, 60 s.

import type { Redis } from 'ioredis';
import { newSecret, putSealed, secretFrom, takeSealed } from './sealed.js';
import type { Tenant } from './tenant.js';

export const REQUEST_URI_PREFIX = 'urn:dac:request:';
export const REQUEST_URI_LIFETIME_SECONDS = 60;

export type BlockingVariant = 'malicious_compliance' | 'restricted';

/** What the pushed request carries into the flow. Never evidence. */
export interface PushedRequest {
  app: string;
  /** The request's jti, returned as `req` in the answer. */
  jti: string;
  state: string;
  returnUri: string;
  profile: string;
  variant: BlockingVariant;
  subject?: string;
  confirmEmail?: string;
  /** NumericDate after which the request_uri is no longer valid. */
  exp: number;
}

export async function pushRequest(
  redis: Redis,
  tenant: Tenant,
  request: Omit<PushedRequest, 'exp'>,
  now: number,
): Promise<{ requestUri: string; expiresIn: number }> {
  const { secret, text } = newSecret();
  const value: PushedRequest = { ...request, exp: now + REQUEST_URI_LIFETIME_SECONDS };
  await putSealed(redis, tenant, 'par', secret, value, REQUEST_URI_LIFETIME_SECONDS * 1000);
  return { requestUri: `${REQUEST_URI_PREFIX}${text}`, expiresIn: REQUEST_URI_LIFETIME_SECONDS };
}

/** Takes a pushed request: atomic, so a request_uri starts at most one flow. */
export async function consumeRequest(
  redis: Redis,
  tenant: Tenant,
  requestUri: string,
  now: number,
): Promise<PushedRequest | null> {
  if (typeof requestUri !== 'string' || !requestUri.startsWith(REQUEST_URI_PREFIX)) return null;
  const secret = secretFrom(requestUri.slice(REQUEST_URI_PREFIX.length));
  if (!secret) return null;
  const req = await takeSealed<PushedRequest>(redis, tenant, 'par', secret);
  if (!req || req.exp <= now) return null;
  return req;
}
