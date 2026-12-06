// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Short-lived Redis entries named and sealed by a random 32-byte secret that
// only the holder of a handle knows: pushed requests (the secret is the
// `request_uri`), codes (the secret is the code) and flows (the secret is the
// flow cookie). Each is stored with format v1's flow sealing (spec 3.3):
// key = flowHandle(secret), value = sealFlow(value, secret, tenant), 4137 bytes.
// So Redis alone shows neither a subject, a state, a return URI nor an answer,
// and an entry copied under another tenant's prefix does not open.

import { FlowError, flowHandle, openFlow, sealFlow, toBase64Url } from '@herodes/formats';
import type { Redis } from 'ioredis';
import type { Tenant } from './tenant.js';

export type SealedKind = 'par' | 'code' | 'flow' | 'del';

const HANDLE = /^[A-Za-z0-9_-]{43}$/;

export function newSecret(): { secret: Uint8Array; text: string } {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  return { secret, text: toBase64Url(secret) };
}

/** The 32-byte secret behind a 43-character base64url handle, or null. */
export function secretFrom(text: string): Uint8Array | null {
  if (typeof text !== 'string' || !HANDLE.test(text)) return null;
  const bytes = new Uint8Array(Buffer.from(text, 'base64url'));
  // Rejects non-canonical encodings (stray bits in the last character).
  return bytes.length === 32 && toBase64Url(bytes) === text ? bytes : null;
}

export function sealedKey(tenant: Tenant, kind: SealedKind, secret: Uint8Array): string {
  return `${tenant.prefix}${kind}:${flowHandle(secret)}`;
}

/**
 * Stores a sealed entry. `mode` NX creates only, XX replaces only an entry that
 * still exists; the result says whether the write happened.
 */
export async function putSealed(
  redis: Redis,
  tenant: Tenant,
  kind: SealedKind,
  secret: Uint8Array,
  value: unknown,
  ttlMs: number,
  mode?: 'NX' | 'XX',
): Promise<boolean> {
  const blob = Buffer.from(sealFlow(value, secret, tenant.id));
  const key = sealedKey(tenant, kind, secret);
  const px = Math.max(1, Math.ceil(ttlMs));
  const res =
    mode === 'NX'
      ? await redis.set(key, blob, 'PX', px, 'NX')
      : mode === 'XX'
        ? await redis.set(key, blob, 'PX', px, 'XX')
        : await redis.set(key, blob, 'PX', px);
  return res === 'OK';
}

function open<T>(blob: Buffer | null, secret: Uint8Array, tenant: Tenant): T | null {
  if (!blob) return null;
  try {
    return openFlow<T>(new Uint8Array(blob), secret, tenant.id);
  } catch (e) {
    if (e instanceof FlowError) return null;
    throw e;
  }
}

export async function getSealed<T>(
  redis: Redis,
  tenant: Tenant,
  kind: SealedKind,
  secret: Uint8Array,
): Promise<T | null> {
  return open<T>(await redis.getBuffer(sealedKey(tenant, kind, secret)), secret, tenant);
}

/** Reads and deletes in one step: of two concurrent takers, only one gets the value. */
export async function takeSealed<T>(
  redis: Redis,
  tenant: Tenant,
  kind: SealedKind,
  secret: Uint8Array,
): Promise<T | null> {
  return open<T>(await redis.getdelBuffer(sealedKey(tenant, kind, secret)), secret, tenant);
}
