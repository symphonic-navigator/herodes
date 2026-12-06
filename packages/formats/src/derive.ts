// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Key derivation, spec 4.2 (M5):
//   salt        = HMAC-SHA-256(tenant_secret, "herodes/v1/argon2-salt")
//   k           = Argon2id(input, salt, m = 64 MiB, t = 2, p = 1, len = 32)
//   lookup_id   = HKDF-SHA-256(ikm = k, salt = tenant_secret, info = "herodes/v1/lookup",  32)
//   content_key = HKDF-SHA-256(ikm = k, salt = tenant_secret, info = "herodes/v1/content", 32)
//
// Argon2id comes from the runtime's native node:crypto argon2() (spike 1C): it runs on the
// thread pool, so the event loop stays free. The tests cross-check it against hash-wasm.

import { argon2 } from 'node:crypto';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8 } from './bytes.js';

export interface Argon2Params {
  /** Memory in KiB. */
  readonly m: number;
  /** Passes. */
  readonly t: number;
  /** Parallelism. */
  readonly p: number;
  /** Output length in bytes. */
  readonly len: number;
}

/** Part of format v1: changing these needs a new format version. */
export const ARGON2_V1: Argon2Params = { m: 65536, t: 2, p: 1, len: 32 } as const;

export const TENANT_SECRET_LENGTH = 32;

export interface DerivedKeys {
  lookupId: Uint8Array;
  contentKey: Uint8Array;
}

export function argon2Salt(tenantSecret: Uint8Array): Uint8Array {
  return hmac(sha256, tenantSecret, utf8('herodes/v1/argon2-salt'));
}

function argon2id(
  message: Uint8Array,
  nonce: Uint8Array,
  params: Argon2Params,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message,
        nonce,
        parallelism: params.p,
        passes: params.t,
        memory: params.m,
        tagLength: params.len,
      },
      (err, key) => (err ? reject(err) : resolve(new Uint8Array(key))),
    );
  });
}

export async function deriveKeys(
  input: Uint8Array,
  tenantSecret: Uint8Array,
  params: Argon2Params = ARGON2_V1,
): Promise<DerivedKeys> {
  if (tenantSecret.length !== TENANT_SECRET_LENGTH) {
    throw new RangeError(`tenant secret must be ${TENANT_SECRET_LENGTH} bytes`);
  }
  const k = await argon2id(input, argon2Salt(tenantSecret), params);
  try {
    return {
      lookupId: hkdf(sha256, k, tenantSecret, utf8('herodes/v1/lookup'), 32),
      contentKey: hkdf(sha256, k, tenantSecret, utf8('herodes/v1/content'), 32),
    };
  } finally {
    k.fill(0);
  }
}
