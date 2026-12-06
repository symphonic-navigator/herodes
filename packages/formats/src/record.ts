// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Record format v1, spec 4.3:
//   c   = 0x01 || nonce (24) || XChaCha20-Poly1305(content_key, nonce, plaintext, aad)
//   aad = "herodes/v1/record" 0x00 tenant 0x00 lookup_id
// plaintext is canonical JSON right-padded with 0x00 to 128 bytes, so every record,
// confirmed or blocked, is 169 bytes long (M2).

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { concatBytes, fromUtf8, nulJoin, utf8 } from './bytes.js';

export type Assurance = 'verified' | 'estimated' | 'declared';

export type ConfirmedContent = {
  k: 'c';
  th: 18;
  /** Confirmation time, unix seconds. */
  at: number;
  /** Method, `<driver>:<method>`. */
  m: string;
  a: Assurance;
  /** Profile name. */
  p: string;
};

export type BlockedContent = {
  k: 'b';
  /** Blocked until, unix seconds. */
  u: number;
  /** Paid methods blocked until, unix seconds. */
  pu?: number;
};

export type RecordContent = ConfirmedContent | BlockedContent;

export const RECORD_V1 = 0x01;
export const RECORD_PLAINTEXT_LENGTH = 128;
export const RECORD_NONCE_LENGTH = 24;
export const RECORD_V1_LENGTH = 1 + RECORD_NONCE_LENGTH + RECORD_PLAINTEXT_LENGTH + 16; // 169

/**
 * Name limits that keep the longest confirmed record inside 128 bytes. The configuration
 * schema enforces the same patterns, so a valid configuration can always be written.
 */
export const METHOD_PATTERN = /^[a-z0-9-]{1,12}:[a-z0-9-]{1,19}$/;
export const PROFILE_PATTERN = /^[a-z0-9-]{1,24}$/;
/** Unix seconds, 0 to 9999999999 (until the year 2286): at most ten digits. */
export const MAX_TIMESTAMP = 9_999_999_999;

const ASSURANCES: readonly string[] = ['verified', 'estimated', 'declared'];
const TENANT = /^[a-z0-9-]{1,32}$/;

export class RecordError extends Error {
  override name = 'RecordError';
}

function isTimestamp(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= MAX_TIMESTAMP;
}

/** Canonical JSON in the key order of spec 4.3. Throws RecordError on invalid content. */
export function canonicalRecordJson(content: RecordContent): string {
  if (content.k === 'c') {
    const { th, at, m, a, p } = content;
    if (th !== 18) throw new RecordError('invalid threshold');
    if (!isTimestamp(at)) throw new RecordError('invalid confirmation time');
    if (typeof m !== 'string' || !METHOD_PATTERN.test(m)) throw new RecordError('invalid method');
    if (!ASSURANCES.includes(a)) throw new RecordError('invalid assurance');
    if (typeof p !== 'string' || !PROFILE_PATTERN.test(p)) throw new RecordError('invalid profile');
    return JSON.stringify({ k: 'c', th, at, m, a, p });
  }
  if (content.k === 'b') {
    const { u, pu } = content;
    if (!isTimestamp(u)) throw new RecordError('invalid block end');
    if (pu === undefined) return JSON.stringify({ k: 'b', u });
    if (!isTimestamp(pu)) throw new RecordError('invalid paid block end');
    return JSON.stringify({ k: 'b', u, pu });
  }
  throw new RecordError('invalid record kind');
}

export function recordAad(tenant: string, lookupId: Uint8Array): Uint8Array {
  if (!TENANT.test(tenant)) throw new RecordError('invalid tenant');
  if (lookupId.length !== 32) throw new RecordError('invalid lookup id');
  return nulJoin('herodes/v1/record', tenant, lookupId);
}

function checkKey(contentKey: Uint8Array): void {
  if (contentKey.length !== 32) throw new RecordError('invalid content key');
}

export function sealRecord(
  content: RecordContent,
  contentKey: Uint8Array,
  tenant: string,
  lookupId: Uint8Array,
  nonce: Uint8Array = randomBytes(RECORD_NONCE_LENGTH),
): Uint8Array {
  checkKey(contentKey);
  if (nonce.length !== RECORD_NONCE_LENGTH) throw new RecordError('invalid nonce');
  const json = utf8(canonicalRecordJson(content));
  // Defence in depth: the patterns above cap content at 119 bytes.
  if (json.length > RECORD_PLAINTEXT_LENGTH) throw new RecordError('record content too long');
  const plaintext = new Uint8Array(RECORD_PLAINTEXT_LENGTH);
  plaintext.set(json);
  const sealed = xchacha20poly1305(contentKey, nonce, recordAad(tenant, lookupId)).encrypt(
    plaintext,
  );
  return concatBytes(new Uint8Array([RECORD_V1]), nonce, sealed);
}

/** Opens a record. Any failure, including a wrong key, tenant or lookup id, throws RecordError. */
export function openRecord(
  c: Uint8Array,
  contentKey: Uint8Array,
  tenant: string,
  lookupId: Uint8Array,
): RecordContent {
  checkKey(contentKey);
  if (c.length !== RECORD_V1_LENGTH || c[0] !== RECORD_V1) throw new RecordError('unknown record');
  const aad = recordAad(tenant, lookupId);
  let plaintext: Uint8Array;
  try {
    plaintext = xchacha20poly1305(contentKey, c.subarray(1, 1 + RECORD_NONCE_LENGTH), aad).decrypt(
      c.subarray(1 + RECORD_NONCE_LENGTH),
    );
  } catch {
    throw new RecordError('record does not open');
  }
  const end = plaintext.indexOf(0);
  const jsonBytes = end === -1 ? plaintext : plaintext.subarray(0, end);
  if (plaintext.subarray(jsonBytes.length).some((b) => b !== 0)) {
    throw new RecordError('invalid record padding');
  }
  let content: RecordContent;
  let json: string;
  try {
    json = fromUtf8(jsonBytes);
    content = JSON.parse(json) as RecordContent;
  } catch {
    throw new RecordError('invalid record content');
  }
  // Only the canonical form is accepted: re-serialising must give the same bytes.
  if (typeof content !== 'object' || content === null || canonicalRecordJson(content) !== json) {
    throw new RecordError('invalid record content');
  }
  return content;
}
