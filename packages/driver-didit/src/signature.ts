// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Didit's webhook signature (spike 1B): HMAC-SHA256 with the webhook
// destination's shared secret, hex. `X-Signature-V2` is over the canonical
// JSON (keys sorted recursively, arrays in order, compact, Unicode
// unescaped, whole-valued floats as integers, which JSON.parse and
// JSON.stringify already do); `X-Signature` is over the raw body. Either is
// accepted, as Didit's own verification order does; the deprecated
// `X-Signature-Simple` is not, because it does not cover the body.
// `X-Timestamp` (epoch seconds) must be within 300 s of now, and so must the
// signed `timestamp` in the body when it is there (the header is not signed).

import { createHmac, timingSafeEqual } from 'node:crypto';

/** Webhooks more than this far from now are refused (Didit's documented tolerance). */
export const WEBHOOK_SKEW_SECONDS = 300;

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value).sort())
    out[k] = sortKeys((value as Record<string, unknown>)[k]);
  return out;
}

export function canonicalJson(body: unknown): string {
  return JSON.stringify(sortKeys(body));
}

function hmacHex(secret: string, data: string): Buffer {
  return createHmac('sha256', secret).update(data, 'utf8').digest();
}

function matches(header: string | null, expected: Buffer): boolean {
  if (!header || !/^[0-9a-fA-F]{64}$/.test(header)) return false;
  return timingSafeEqual(Buffer.from(header, 'hex'), expected);
}

/** The parsed body when the webhook is authentic and fresh, otherwise null. */
export function verifyWebhook(
  secret: string,
  raw: string,
  headers: Headers,
  nowSeconds: number,
): { body: unknown } | null {
  const ts = headers.get('x-timestamp');
  if (!ts || !/^\d{1,12}$/.test(ts)) return null;
  if (Math.abs(nowSeconds - Number(ts)) > WEBHOOK_SKEW_SECONDS) return null;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  // The header is not signed; the body's own `timestamp` is, and must be fresh too.
  const signedTs = (body as Record<string, unknown>).timestamp;
  if (signedTs !== undefined) {
    if (typeof signedTs !== 'number' || Math.abs(nowSeconds - signedTs) > WEBHOOK_SKEW_SECONDS) {
      return null;
    }
  }
  const v2 = matches(headers.get('x-signature-v2'), hmacHex(secret, canonicalJson(body)));
  const v1 = !v2 && matches(headers.get('x-signature'), hmacHex(secret, raw));
  return v2 || v1 ? { body } : null;
}
