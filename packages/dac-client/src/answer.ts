// SPDX-License-Identifier: MIT
//
// Verification of a service answer (DAC 5.6 and 9.4): signature against the
// tenant's JWKS, alg, typ, iss, aud, exp, jti not seen, req and state equal to
// the stored values, no claim outside the table. Each failure throws a
// DacAnswerError whose reason matches spec/v1/vectors/answers.json.

import { type CryptoKey, compactVerify, importJWK, type JWK } from 'jose';
import { DacAnswerError, type DacAnswerReason } from './errors';
import type { JtiStore } from './jti';
import { ANSWER_LIFETIME_SECONDS, SKEW_SECONDS, TYP } from './sign';

export type DacResult = 'confirmed' | 'not_confirmed';

/** Where the service's public keys come from. */
export interface JWKSource {
  /** The public JWK published under `kid`, or undefined when there is none. */
  key(kid: string): Promise<JWK | undefined>;
}

/** A fixed JWKS, for tests or an app that pins the service's keys. */
export function staticJwks(jwks: { keys: JWK[] }): JWKSource {
  return { key: async (kid) => jwks.keys.find((k) => k.kid === kid) };
}

/** What the app stored before redirecting (or sent with the lookup). */
export interface AnswerExpectation {
  /** The tenant's issuer, e.g. https://age.example.org/t/acme. */
  issuer: string;
  /** The app's app_id. */
  appId: string;
  /** The jti of the pushed request or lookup this answers. */
  req: string;
  /** Flows: the request's state. Lookups: leave out; the answer must then carry none. */
  state?: string;
}

const ALLOWED = new Set(['iss', 'aud', 'iat', 'exp', 'jti', 'req', 'state', 'result']);
const REQUIRED = ['iss', 'aud', 'iat', 'exp', 'jti', 'req', 'result'] as const;
const HEADER_KEYS = ['jwk', 'jku', 'x5u', 'x5c'];
const B64URL = /^[A-Za-z0-9_-]*$/;

const fail = (reason: DacAnswerReason): never => {
  throw new DacAnswerError(reason);
};

function parseObject(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('malformed');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('malformed');
  return value as Record<string, unknown>;
}

async function publicKey(jwk: JWK): Promise<CryptoKey> {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') fail('kid');
  // Only the public coordinates: a published private part is never used.
  const { kty, crv, x, y } = jwk;
  try {
    return (await importJWK({ kty, crv, x, y }, 'ES256')) as CryptoKey;
  } catch {
    return fail('kid');
  }
}

const isInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Verifies an answer and returns its result. `now` is NumericDate seconds.
 * The `jti` is remembered only once everything else is valid.
 */
export async function verifyAnswer(
  jws: string,
  expect: AnswerExpectation,
  jwks: JWKSource,
  jtiStore: JtiStore,
  now: number,
): Promise<DacResult> {
  if (typeof jws !== 'string') fail('malformed');
  const parts = jws.split('.');
  if (parts.length !== 3) fail('malformed');
  const [h = '', , s = ''] = parts;
  if (!B64URL.test(s)) fail('malformed');

  if (!B64URL.test(h)) fail('malformed');
  const header = parseObject(Buffer.from(h, 'base64url').toString('utf8'));
  if (header.alg !== 'ES256') fail('alg');
  if (header.typ !== TYP.answer) fail('typ');
  if (HEADER_KEYS.some((k) => k in header)) fail('header_key');
  if ('crit' in header) fail('crit');
  if (typeof header.kid !== 'string' || header.kid === '') fail('kid');

  const jwk = await jwks.key(header.kid as string);
  if (!jwk) fail('kid');
  const key = await publicKey(jwk as JWK);

  let payloadBytes: Uint8Array;
  try {
    ({ payload: payloadBytes } = await compactVerify(jws, key, { algorithms: ['ES256'] }));
  } catch {
    return fail('signature');
  }
  const p = parseObject(new TextDecoder().decode(payloadBytes));

  for (const c of REQUIRED) if (!(c in p)) fail('missing_claim');
  for (const c of Object.keys(p)) if (!ALLOWED.has(c)) fail('extra_claim');
  if (p.result !== 'confirmed' && p.result !== 'not_confirmed') fail('result');
  if (
    typeof p.iss !== 'string' ||
    typeof p.aud !== 'string' ||
    !isInt(p.iat) ||
    !isInt(p.exp) ||
    typeof p.jti !== 'string' ||
    p.jti === '' ||
    typeof p.req !== 'string' ||
    ('state' in p && typeof p.state !== 'string')
  ) {
    fail('claim_type');
  }

  if (p.iss !== expect.issuer) fail('iss');
  if (p.aud !== expect.appId) fail('aud');
  if (p.req !== expect.req) fail('req');
  if (expect.state === undefined ? 'state' in p : p.state !== expect.state) fail('state');

  const iat = p.iat as number;
  const exp = p.exp as number;
  if (exp - iat !== ANSWER_LIFETIME_SECONDS) fail('answer_lifetime');
  // RFC 7519 4.1.4: not on or after exp, with the skew of DAC 2.
  if (exp <= now - SKEW_SECONDS) fail('expired');

  if (await jtiStore.seenBefore(p.jti as string, exp)) fail('replay');
  return p.result as DacResult;
}
