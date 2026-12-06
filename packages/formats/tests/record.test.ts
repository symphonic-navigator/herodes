// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import {
  fromHex,
  openRecord,
  RECORD_V1_LENGTH,
  type RecordContent,
  RecordError,
  sealRecord,
  toHex,
} from '../src/index.js';
import { loadVectors } from './vectors.js';

const V = loadVectors('record.json');
const key = fromHex(V.content_key_hex);
const lookupId = fromHex(V.lookup_id_hex);
const tenant: string = V.tenant;

describe('vectors', () => {
  test('length is 169', () => {
    expect(RECORD_V1_LENGTH).toBe(169);
    expect(V.length).toBe(169);
  });

  for (const c of V.cases) {
    test(`seal: ${c.name}`, () => {
      const sealed = sealRecord(c.content, key, tenant, lookupId, fromHex(c.nonce_hex));
      expect(sealed.length).toBe(169);
      expect(toHex(sealed)).toBe(c.record_hex);
    });

    test(`open: ${c.name}`, () => {
      expect(openRecord(fromHex(c.record_hex), key, tenant, lookupId)).toEqual(c.content);
    });
  }

  for (const c of V.invalid) {
    test(`refuses: ${c.name}`, () => {
      expect(() =>
        openRecord(fromHex(c.record_hex), key, c.tenant, fromHex(c.lookup_id_hex)),
      ).toThrow(RecordError);
    });
  }
});

describe('sealing', () => {
  const confirmed: RecordContent = {
    k: 'c',
    th: 18,
    at: 1796558400,
    m: 'eudi:wallet',
    a: 'verified',
    p: 'eu',
  };

  test('every record is 169 bytes, confirmed and blocked alike', () => {
    expect(sealRecord(confirmed, key, tenant, lookupId).length).toBe(169);
    expect(sealRecord({ k: 'b', u: 0 }, key, tenant, lookupId).length).toBe(169);
    expect(sealRecord({ k: 'b', u: 1, pu: 2 }, key, tenant, lookupId).length).toBe(169);
  });

  test('a random nonce is used by default', () => {
    const a = sealRecord(confirmed, key, tenant, lookupId);
    const b = sealRecord(confirmed, key, tenant, lookupId);
    expect(toHex(a)).not.toBe(toHex(b));
    expect(openRecord(a, key, tenant, lookupId)).toEqual(confirmed);
  });

  test('a wrong content key fails to open', () => {
    const sealed = sealRecord(confirmed, key, tenant, lookupId);
    expect(() => openRecord(sealed, new Uint8Array(32), tenant, lookupId)).toThrow(RecordError);
  });

  test('a method or profile beyond the limits throws instead of overflowing 128 bytes', () => {
    const bad = (patch: Record<string, unknown>) => () =>
      sealRecord({ ...confirmed, ...patch } as RecordContent, key, tenant, lookupId);
    expect(bad({ m: 'abcdefghijklm:x' })).toThrow(RecordError);
    expect(bad({ m: 'eudi:abcdefghijklmnopqrst' })).toThrow(RecordError);
    expect(bad({ m: 'eudi' })).toThrow(RecordError);
    expect(bad({ p: 'abcdefghijklmnopqrstuvwxy' })).toThrow(RecordError);
    expect(bad({ p: 'EU' })).toThrow(RecordError);
  });

  test('invalid content throws', () => {
    const bad = (c: unknown) => () => sealRecord(c as RecordContent, key, tenant, lookupId);
    expect(bad({ ...confirmed, th: 16 })).toThrow(RecordError);
    expect(bad({ ...confirmed, at: 1.5 })).toThrow(RecordError);
    expect(bad({ ...confirmed, at: -1 })).toThrow(RecordError);
    expect(bad({ ...confirmed, at: 10_000_000_000 })).toThrow(RecordError);
    expect(bad({ ...confirmed, a: 'guessed' })).toThrow(RecordError);
    expect(bad({ k: 'b', u: '1' })).toThrow(RecordError);
    expect(bad({ k: 'b', u: 1, pu: null })).toThrow(RecordError);
    expect(bad({ k: 'x' })).toThrow(RecordError);
  });

  test('extra fields are not written', () => {
    const sealed = sealRecord(
      { ...confirmed, dob: '2000-01-01' } as unknown as RecordContent,
      key,
      tenant,
      lookupId,
    );
    expect(openRecord(sealed, key, tenant, lookupId)).toEqual(confirmed);
  });

  test('bad keys, tenants and lookup ids throw', () => {
    expect(() => sealRecord(confirmed, new Uint8Array(16), tenant, lookupId)).toThrow(RecordError);
    expect(() => sealRecord(confirmed, key, 'Acme', lookupId)).toThrow(RecordError);
    expect(() => sealRecord(confirmed, key, tenant, new Uint8Array(31))).toThrow(RecordError);
    expect(() => sealRecord(confirmed, key, tenant, lookupId, new Uint8Array(12))).toThrow(
      RecordError,
    );
  });
});
