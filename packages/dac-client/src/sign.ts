// SPDX-License-Identifier: MIT
//
// App-signed DAC messages (DAC 5): compact JWS, ES256, header
// {alg, typ, kid}, common claims iss, aud, iat, exp = iat + 120, jti.

import { CompactSign, type CryptoKey, importJWK, type JWK } from 'jose';
import { DacUsageError } from './errors';

/** Clock skew tolerance in both directions (DAC 2). */
export const SKEW_SECONDS = 30;
/** Lifetime of every app-signed message: exp - iat (DAC 5). */
export const REQUEST_LIFETIME_SECONDS = 120;
/** Lifetime of every answer: exp - iat (DAC 5.6). */
export const ANSWER_LIFETIME_SECONDS = 300;

export type MessageKind = 'request' | 'redeem' | 'lookup' | 'delete';

export const TYP = {
  request: 'dac-request+jwt',
  redeem: 'dac-redeem+jwt',
  lookup: 'dac-lookup+jwt',
  delete: 'dac-delete+jwt',
  answer: 'dac-answer+jwt',
} as const;

const APP_ID = /^[a-z0-9-]{1,64}$/;

/** A fresh `jti`: 16 random bytes as base64url, 22 characters (DAC 5 allows 16 to 64). */
export function newJti(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
}

/** Checks the shape of an app's private ES256 key and imports it. Never echoes the key. */
export async function importAppKey(privateJwk: JWK): Promise<CryptoKey> {
  if (
    typeof privateJwk !== 'object' ||
    privateJwk === null ||
    privateJwk.kty !== 'EC' ||
    privateJwk.crv !== 'P-256' ||
    typeof privateJwk.d !== 'string'
  ) {
    throw new DacUsageError('the app key must be a private EC P-256 JWK');
  }
  const { kty, crv, x, y, d } = privateJwk;
  try {
    return (await importJWK({ kty, crv, x, y, d }, 'ES256')) as CryptoKey;
  } catch {
    throw new DacUsageError('the app key must be a private EC P-256 JWK');
  }
}

export interface Signer {
  appId: string;
  audience: string;
  kid: string;
  key: CryptoKey;
}

export function checkAppId(appId: string): void {
  if (typeof appId !== 'string' || !APP_ID.test(appId)) {
    throw new DacUsageError('appId must match [a-z0-9-]{1,64}');
  }
}

/**
 * Signs one app message. `claims` are the message-specific claims; the common
 * claims are set here and cannot be overridden by them.
 */
export async function signMessage(
  signer: Signer,
  kind: MessageKind,
  claims: Record<string, unknown>,
  now: number,
): Promise<{ jws: string; jti: string }> {
  const iat = Math.floor(now);
  const jti = newJti();
  const payload = {
    ...claims,
    iss: signer.appId,
    aud: signer.audience,
    iat,
    exp: iat + REQUEST_LIFETIME_SECONDS,
    jti,
  };
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', typ: TYP[kind], kid: signer.kid })
    .sign(signer.key);
  return { jws, jti };
}
