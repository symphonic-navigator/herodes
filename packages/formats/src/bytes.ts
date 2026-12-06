// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Byte helpers shared by the format code. Strings in formats are always UTF-8.

import { Buffer } from 'node:buffer';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function utf8(s: string): Uint8Array {
  return encoder.encode(s);
}

/** Decodes UTF-8, throwing on invalid input instead of inserting U+FFFD. */
export function fromUtf8(b: Uint8Array): string {
  return decoder.decode(b);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Fields joined by a single 0x00 byte, as in every herodes/v1 label. */
export function nulJoin(...fields: (string | Uint8Array)[]): Uint8Array {
  const parts: Uint8Array[] = [];
  fields.forEach((f, i) => {
    if (i > 0) parts.push(new Uint8Array([0]));
    parts.push(typeof f === 'string' ? utf8(f) : f);
  });
  return concatBytes(...parts);
}

export function toBase64Url(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64url');
}

export function toHex(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex');
}

export function fromHex(s: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(s)) throw new TypeError('invalid hex');
  return new Uint8Array(Buffer.from(s, 'hex'));
}
