// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A small, strict CBOR decoder (RFC 8949), enough to read an ISO 18013-5
// DeviceResponse. The verifier sidecar has checked the presentation's
// signatures, issuer trust and session binding before the driver sees it;
// the driver only reads one boolean out of it. Definite and indefinite
// lengths, tags, floats and simple values; limits on depth and size so a
// hostile input cannot exhaust memory. Anything malformed throws.

export class CborTag {
  constructor(
    readonly tag: number,
    readonly value: CborValue,
  ) {}
}

export type CborValue =
  | number
  | bigint
  | string
  | boolean
  | null
  | undefined
  | Uint8Array
  | CborValue[]
  | Map<CborValue, CborValue>
  | CborTag;

const MAX_DEPTH = 32;
const MAX_ITEMS = 100_000;

class Reader {
  pos = 0;
  items = 0;
  constructor(readonly bytes: Uint8Array) {}

  byte(): number {
    if (this.pos >= this.bytes.length) throw new RangeError('truncated cbor');
    return this.bytes[this.pos++] as number;
  }

  take(n: number): Uint8Array {
    if (n > this.bytes.length - this.pos) throw new RangeError('truncated cbor');
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** The argument of a head; `null` for the indefinite marker (31). */
  argument(info: number): number | bigint | null {
    if (info < 24) return info;
    const view = (n: number) => new DataView(this.take(n).slice().buffer);
    if (info === 24) return this.byte();
    if (info === 25) return view(2).getUint16(0);
    if (info === 26) return view(4).getUint32(0);
    if (info === 27) {
      const v = view(8).getBigUint64(0);
      return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
    }
    if (info === 31) return null;
    throw new RangeError('invalid cbor head');
  }
}

function length(arg: number | bigint | null): number | null {
  if (arg === null) return null;
  if (typeof arg === 'bigint') throw new RangeError('cbor length too large');
  return arg;
}

function half(bits: number): number {
  const exp = (bits >> 10) & 0x1f;
  const frac = bits & 0x3ff;
  const sign = bits & 0x8000 ? -1 : 1;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac ? Number.NaN : sign * Number.POSITIVE_INFINITY;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

function item(r: Reader, depth: number): CborValue {
  if (depth > MAX_DEPTH) throw new RangeError('cbor nested too deep');
  if (++r.items > MAX_ITEMS) throw new RangeError('cbor too large');
  const head = r.byte();
  const major = head >> 5;
  const info = head & 0x1f;
  switch (major) {
    case 0: {
      const v = r.argument(info);
      if (v === null) throw new RangeError('invalid cbor integer');
      return v;
    }
    case 1: {
      const v = r.argument(info);
      if (v === null) throw new RangeError('invalid cbor integer');
      return typeof v === 'bigint' ? -1n - v : -1 - v;
    }
    case 2:
    case 3: {
      const n = length(r.argument(info));
      let bytes: Uint8Array;
      if (n === null) {
        const parts: Uint8Array[] = [];
        for (;;) {
          if (r.bytes[r.pos] === 0xff) {
            r.pos++;
            break;
          }
          const part = item(r, depth + 1);
          const ok = major === 2 ? part instanceof Uint8Array : typeof part === 'string';
          if (!ok) throw new RangeError('invalid cbor chunk');
          parts.push(
            typeof part === 'string' ? new TextEncoder().encode(part) : (part as Uint8Array),
          );
        }
        bytes = Buffer.concat(parts);
      } else {
        bytes = r.take(n).slice();
      }
      return major === 2 ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    case 4: {
      const n = length(r.argument(info));
      const out: CborValue[] = [];
      if (n === null) {
        while (r.bytes[r.pos] !== 0xff) out.push(item(r, depth + 1));
        r.pos++;
      } else {
        if (n > r.bytes.length - r.pos) throw new RangeError('truncated cbor');
        for (let i = 0; i < n; i++) out.push(item(r, depth + 1));
      }
      return out;
    }
    case 5: {
      const n = length(r.argument(info));
      const out = new Map<CborValue, CborValue>();
      const put = () => {
        const k = item(r, depth + 1);
        if (out.has(k)) throw new RangeError('duplicate cbor key');
        out.set(k, item(r, depth + 1));
      };
      if (n === null) {
        while (r.bytes[r.pos] !== 0xff) put();
        r.pos++;
      } else {
        if (n > r.bytes.length - r.pos) throw new RangeError('truncated cbor');
        for (let i = 0; i < n; i++) put();
      }
      return out;
    }
    case 6: {
      const tag = r.argument(info);
      if (tag === null || typeof tag === 'bigint') throw new RangeError('invalid cbor tag');
      return new CborTag(tag, item(r, depth + 1));
    }
    default: {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 23) return undefined;
      if (info === 24) {
        r.byte();
        return undefined;
      }
      if (info === 25) return half(new DataView(r.take(2).slice().buffer).getUint16(0));
      if (info === 26) return new DataView(r.take(4).slice().buffer).getFloat32(0);
      if (info === 27) return new DataView(r.take(8).slice().buffer).getFloat64(0);
      if (info < 20) return undefined;
      throw new RangeError('invalid cbor simple value');
    }
  }
}

/** Decodes exactly one CBOR item; trailing bytes are an error. */
export function decodeCbor(bytes: Uint8Array): CborValue {
  const r = new Reader(bytes);
  const v = item(r, 0);
  if (r.pos !== bytes.length) throw new RangeError('trailing cbor bytes');
  return v;
}
