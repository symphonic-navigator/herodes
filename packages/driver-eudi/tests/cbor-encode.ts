// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A minimal CBOR encoder for tests: builds DeviceResponses for the verifier mock.

import { CborTag, type CborValue } from '../src/cbor.js';

function head(major: number, n: number): Uint8Array {
  if (n < 24) return Uint8Array.of((major << 5) | n);
  if (n < 0x100) return Uint8Array.of((major << 5) | 24, n);
  if (n < 0x10000) return Uint8Array.of((major << 5) | 25, n >> 8, n & 0xff);
  const b = new Uint8Array(5);
  b[0] = (major << 5) | 26;
  new DataView(b.buffer).setUint32(1, n);
  return b;
}

export function encodeCbor(v: CborValue): Uint8Array {
  const parts: Uint8Array[] = [];
  const enc = (x: CborValue): void => {
    if (x === false) parts.push(Uint8Array.of(0xf4));
    else if (x === true) parts.push(Uint8Array.of(0xf5));
    else if (x === null) parts.push(Uint8Array.of(0xf6));
    else if (x === undefined) parts.push(Uint8Array.of(0xf7));
    else if (typeof x === 'number') {
      if (!Number.isInteger(x)) {
        const b = new Uint8Array(9);
        b[0] = 0xfb;
        new DataView(b.buffer).setFloat64(1, x);
        parts.push(b);
      } else parts.push(x >= 0 ? head(0, x) : head(1, -1 - x));
    } else if (typeof x === 'bigint') throw new TypeError('bigint not supported');
    else if (typeof x === 'string') {
      const s = new TextEncoder().encode(x);
      parts.push(head(3, s.length), s);
    } else if (x instanceof Uint8Array) parts.push(head(2, x.length), x);
    else if (Array.isArray(x)) {
      parts.push(head(4, x.length));
      for (const i of x) enc(i);
    } else if (x instanceof Map) {
      parts.push(head(5, x.size));
      for (const [k, val] of x) {
        enc(k);
        enc(val);
      }
    } else if (x instanceof CborTag) {
      parts.push(head(6, x.tag));
      enc(x.value);
    }
  };
  enc(v);
  return new Uint8Array(Buffer.concat(parts));
}

/** A map from plain object entries, keeping order. */
export const m = (o: Record<string, CborValue>): Map<CborValue, CborValue> =>
  new Map(Object.entries(o));

export interface DeviceResponseOptions {
  docType: string;
  namespace: string;
  /** The value of `age_over_18`; omit to leave the element out. */
  ageOver18?: CborValue;
  /** More elements the wallet discloses beyond what was asked. */
  extra?: Record<string, CborValue>;
  /** More documents than the one asked for. */
  documents?: number;
  status?: number;
}

/** An ISO 18013-5 DeviceResponse, base64url, with a dummy issuerAuth and deviceSigned. */
export function deviceResponse(o: DeviceResponseOptions): string {
  const items: CborValue[] = [];
  let id = 0;
  const element = (name: string, value: CborValue) =>
    new CborTag(
      24,
      encodeCbor(
        m({
          digestID: id++,
          random: new Uint8Array(16).fill(7),
          elementIdentifier: name,
          elementValue: value,
        }),
      ),
    );
  if (o.ageOver18 !== undefined) items.push(element('age_over_18', o.ageOver18));
  for (const [k, v] of Object.entries(o.extra ?? {})) items.push(element(k, v));
  const doc = m({
    docType: o.docType,
    issuerSigned: m({
      nameSpaces: m({ [o.namespace]: items }),
      issuerAuth: [new Uint8Array(3), new Map(), new Uint8Array(4), new Uint8Array(64)],
    }),
    deviceSigned: m({
      nameSpaces: new CborTag(24, encodeCbor(new Map())),
      deviceAuth: m({ deviceSignature: [new Uint8Array(3), new Map(), null, new Uint8Array(64)] }),
    }),
  });
  const docs = Array.from({ length: o.documents ?? 1 }, () => doc);
  return Buffer.from(
    encodeCbor(m({ version: '1.0', documents: docs, status: o.status ?? 0 })),
  ).toString('base64url');
}
