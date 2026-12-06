// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tenant signing keys (spec 4.4, S5). They come from one environment variable
// holding a JSON array of private ES256 JWKs, each with `kid` and `state`:
//   next      published, never signs (published at least 24 h before it does, DAC 4.2)
//   active    published, signs every answer; exactly one
//   retired   published until `retiredAt` + 10 minutes, never signs
// Error messages are static: they never echo a key or its position.

import { type CryptoKey, importJWK, type JWK } from 'jose';
import { ConfigError } from './errors.js';

export type KeyState = 'next' | 'active' | 'retired';

export interface SigningKey {
  kid: string;
  state: KeyState;
  /** Retired keys: when they stopped signing, unix seconds. */
  retiredAt?: number;
  /** Public coordinates only; `d` lives in `privateKey`. */
  publicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  privateJwk: JWK;
}

export interface SigningKeySet {
  keys: SigningKey[];
}

/** Retired keys stay in the JWKS this long after they stop signing. */
export const RETIRED_GRACE_SECONDS = 600;

const KID = /^[A-Za-z0-9._-]{1,64}$/;
const COORD = /^[A-Za-z0-9_-]{43}$/;

function fail(): never {
  throw new ConfigError(
    'signing keys invalid: expected a JSON array of private ES256 JWKs with kid and state, exactly one active',
  );
}

/** Parses and checks the signing keys from their environment value. */
export function loadSigningKeys(envValue: string): SigningKeySet {
  let raw: unknown;
  try {
    raw = JSON.parse(envValue);
  } catch {
    fail();
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) fail();
  const keys: SigningKey[] = [];
  const kids = new Set<string>();
  for (const k of raw as unknown[]) {
    if (typeof k !== 'object' || k === null) fail();
    const j = k as Record<string, unknown>;
    const { kid, state, retiredAt, kty, crv, x, y, d } = j;
    if (typeof kid !== 'string' || !KID.test(kid) || kids.has(kid)) fail();
    if (state !== 'next' && state !== 'active' && state !== 'retired') fail();
    if (kty !== 'EC' || crv !== 'P-256') fail();
    if (typeof x !== 'string' || typeof y !== 'string' || typeof d !== 'string') fail();
    if (!COORD.test(x) || !COORD.test(y) || !COORD.test(d)) fail();
    if (state === 'retired') {
      if (typeof retiredAt !== 'number' || !Number.isSafeInteger(retiredAt) || retiredAt < 0)
        fail();
    } else if (retiredAt !== undefined) fail();
    kids.add(kid);
    keys.push({
      kid,
      state,
      ...(state === 'retired' ? { retiredAt: retiredAt as number } : {}),
      publicJwk: { kty: 'EC', crv: 'P-256', x, y },
      privateJwk: { kty: 'EC', crv: 'P-256', x, y, d },
    });
  }
  if (keys.filter((k) => k.state === 'active').length !== 1) fail();
  return { keys };
}

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid: string;
  alg: 'ES256';
  use: 'sig';
}

/** The JWKS a tenant publishes at `now` (unix seconds): next, active and recently retired keys, public parts only. */
export function publicJwks(set: SigningKeySet, now: number): { keys: PublicJwk[] } {
  return {
    keys: set.keys
      .filter((k) => k.state !== 'retired' || now < (k.retiredAt as number) + RETIRED_GRACE_SECONDS)
      .map((k) => ({ ...k.publicJwk, kid: k.kid, alg: 'ES256', use: 'sig' })),
  };
}

export interface ActiveKey {
  kid: string;
  key: CryptoKey;
}

/** Imports the one active key for signing. */
export async function activeSigningKey(set: SigningKeySet): Promise<ActiveKey> {
  const active = set.keys.find((k) => k.state === 'active');
  if (!active) fail();
  try {
    return { kid: active.kid, key: (await importJWK(active.privateJwk, 'ES256')) as CryptoKey };
  } catch {
    return fail();
  }
}
