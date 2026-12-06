// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Flow state sealing and handles, spec 3.3. The flow cookie holds a random 32-byte flow
// secret; Redis holds the flow under flowHandle(secret) as
//   0x01 || nonce (24) || XChaCha20-Poly1305(HKDF(secret, info "herodes/v1/flow"), nonce,
//                                            padded JSON, aad "herodes/v1/flow")
// The JSON is right-padded with 0x00 to a multiple of 256 bytes, so the stored length does
// not give away the length of the address in the flow.
// Driver references map to the flow handle under referenceHandle(key, driver, reference).

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { concatBytes, fromUtf8, nulJoin, toBase64Url, utf8 } from './bytes.js';

export const FLOW_V1 = 0x01;
export const FLOW_SECRET_LENGTH = 32;
export const FLOW_NONCE_LENGTH = 24;
export const FLOW_PAD_BLOCK = 256;

export class FlowError extends Error {
  override name = 'FlowError';
}

function checkSecret(flowSecret: Uint8Array): void {
  if (flowSecret.length !== FLOW_SECRET_LENGTH) throw new FlowError('invalid flow secret');
}

function flowKey(flowSecret: Uint8Array): Uint8Array {
  return hkdf(sha256, flowSecret, undefined, utf8('herodes/v1/flow'), 32);
}

/** The Redis key part for a flow: base64url HMAC-SHA-256(flowSecret, "herodes/v1/flow-handle"). */
export function flowHandle(flowSecret: Uint8Array): string {
  checkSecret(flowSecret);
  return toBase64Url(hmac(sha256, flowSecret, utf8('herodes/v1/flow-handle')));
}

export function sealFlow(
  state: unknown,
  flowSecret: Uint8Array,
  nonce: Uint8Array = randomBytes(FLOW_NONCE_LENGTH),
): Uint8Array {
  checkSecret(flowSecret);
  if (nonce.length !== FLOW_NONCE_LENGTH) throw new FlowError('invalid nonce');
  const text = JSON.stringify(state);
  if (text === undefined) throw new FlowError('flow state is not JSON');
  const json = utf8(text);
  const plaintext = new Uint8Array(Math.ceil(json.length / FLOW_PAD_BLOCK) * FLOW_PAD_BLOCK);
  plaintext.set(json);
  const key = flowKey(flowSecret);
  try {
    const sealed = xchacha20poly1305(key, nonce, utf8('herodes/v1/flow')).encrypt(plaintext);
    return concatBytes(new Uint8Array([FLOW_V1]), nonce, sealed);
  } finally {
    key.fill(0);
  }
}

/** Opens sealed flow state. The caller validates the shape; this only checks the seal. */
export function openFlow<T>(blob: Uint8Array, flowSecret: Uint8Array): T {
  checkSecret(flowSecret);
  if (blob.length < 1 + FLOW_NONCE_LENGTH + 16 || blob[0] !== FLOW_V1) {
    throw new FlowError('unknown flow');
  }
  const key = flowKey(flowSecret);
  let plaintext: Uint8Array;
  try {
    plaintext = xchacha20poly1305(
      key,
      blob.subarray(1, 1 + FLOW_NONCE_LENGTH),
      utf8('herodes/v1/flow'),
    ).decrypt(blob.subarray(1 + FLOW_NONCE_LENGTH));
  } catch {
    throw new FlowError('flow does not open');
  } finally {
    key.fill(0);
  }
  const end = plaintext.indexOf(0);
  try {
    return JSON.parse(fromUtf8(end === -1 ? plaintext : plaintext.subarray(0, end))) as T;
  } catch {
    throw new FlowError('invalid flow content');
  }
}

/**
 * The Redis key part that maps a driver reference (a provider session id) to its flow:
 * base64url HMAC-SHA-256(key, "herodes/v1/reference" 0x00 driver 0x00 reference).
 */
export function referenceHandle(hmacKey: Uint8Array, driver: string, reference: string): string {
  if (hmacKey.length !== 32) throw new FlowError('invalid reference key');
  if (!/^[a-z0-9-]{1,12}$/.test(driver)) throw new FlowError('invalid driver');
  if (reference === '') throw new FlowError('invalid reference');
  return toBase64Url(hmac(sha256, hmacKey, nulJoin('herodes/v1/reference', driver, reference)));
}
