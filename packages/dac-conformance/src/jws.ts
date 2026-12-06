// SPDX-License-Identifier: MIT
//
// Compact JWS for the suite: signs any header and payload with an ES256 key,
// including the malformed ones a conforming party must refuse (an `alg` that
// does not match the key, `jwk` or `crit` headers), and decodes without
// verifying. Verification goes through jose.

import { compactVerify, exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';

const encoder = new TextEncoder();

export const b64url = (data: Uint8Array | string): string =>
  Buffer.from(typeof data === 'string' ? encoder.encode(data) : data).toString('base64url');

/** A private EC P-256 key ready to sign, with its public JWK. */
export interface SigningKey {
  kid: string;
  privateJwk: JWK;
  publicJwk: JWK;
  key: CryptoKey;
}

export async function newSigningKey(kid: string): Promise<SigningKey> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const { kty, crv, x, y, d } = await exportJWK(privateKey);
  return {
    kid,
    privateJwk: { kty, crv, x, y, d, kid },
    publicJwk: { kty, crv, x, y, kid },
    key: privateKey as CryptoKey,
  };
}

export async function signingKeyFrom(privateJwk: JWK, kid: string): Promise<SigningKey> {
  const { kty, crv, x, y, d } = privateJwk;
  const key = (await importJWK({ kty, crv, x, y, d }, 'ES256')) as CryptoKey;
  return { kid, privateJwk, publicJwk: { kty, crv, x, y, kid }, key };
}

/** Signs `payload` under `header` as given; the signature is always ES256 with `key`. */
export async function signRaw(
  header: Record<string, unknown>,
  payload: Record<string, unknown> | string,
  key: CryptoKey,
): Promise<string> {
  const input = `${b64url(JSON.stringify(header))}.${b64url(
    typeof payload === 'string' ? payload : JSON.stringify(payload),
  )}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** An unsecured JWS (`alg: none`, empty signature). */
export function unsigned(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  return `${b64url(JSON.stringify({ ...header, alg: 'none' }))}.${b64url(JSON.stringify(payload))}.`;
}

export interface Decoded {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Decodes a compact JWS without verifying it; null when it is not one. */
export function decode(jws: string): Decoded | null {
  const parts = jws.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0] as string, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1] as string, 'base64url').toString('utf8'));
    return isObject(header) && isObject(payload) ? { header, payload } : null;
  } catch {
    return null;
  }
}

/** True when `jws` carries a valid ES256 signature by the public key `jwk`. */
export async function verifiesWith(jws: string, jwk: JWK): Promise<boolean> {
  try {
    const { kty, crv, x, y } = jwk;
    const key = await importJWK({ kty, crv, x, y }, 'ES256');
    await compactVerify(jws, key, { algorithms: ['ES256'] });
    return true;
  } catch {
    return false;
  }
}

/** 16 random bytes as base64url: a fresh `jti`, 22 characters. */
export function randomId(bytes = 16): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}
