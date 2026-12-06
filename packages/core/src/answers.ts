// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Service answers, DAC 5.6: ES256 JWS, typ dac-answer+jwt, exactly the claims
// iss, aud, iat, exp (= iat + 300), jti, req, state (flows only), result.
//
// One bit out (DAC 1, 6): `"confirmed"` is four bytes shorter than
// `"not_confirmed"`, so a confirmed payload carries four spaces of JSON
// whitespace before its closing brace. Both answers to the same request then
// have the same length, byte for byte; the claims are unchanged and every JSON
// parser reads them alike. `jti` is always 22 characters and `iat` ten digits.

import { CompactSign } from 'jose';
import type { ActiveKey } from './keys.js';

export type DacResult = 'confirmed' | 'not_confirmed';

export const ANSWER_LIFETIME_SECONDS = 300;

export interface AnswerClaims {
  iss: string;
  aud: string;
  /** NumericDate. */
  iat: number;
  /** The pushed request's or lookup's `jti`. */
  req: string;
  /** Flows only. */
  state?: string;
  result: DacResult;
}

/** 16 random bytes as base64url: always 22 characters. */
export function fixedJti(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
}

const PAD = ' '.repeat('not_confirmed'.length - 'confirmed'.length);

/** The answer's payload bytes, padded so both results have the same length. */
export function answerPayload(claims: AnswerClaims, jti: string): string {
  const { iss, aud, iat, req, state, result } = claims;
  const payload: Record<string, unknown> = {
    iss,
    aud,
    iat,
    exp: iat + ANSWER_LIFETIME_SECONDS,
    jti,
    req,
  };
  if (state !== undefined) payload.state = state;
  payload.result = result;
  const json = JSON.stringify(payload);
  return result === 'confirmed' ? `${json.slice(0, -1)}${PAD}}` : json;
}

export async function signAnswer(key: ActiveKey, claims: AnswerClaims): Promise<string> {
  const payload = new TextEncoder().encode(answerPayload(claims, fixedJti()));
  return new CompactSign(payload)
    .setProtectedHeader({ alg: 'ES256', typ: 'dac-answer+jwt', kid: key.kid })
    .sign(key.key);
}
