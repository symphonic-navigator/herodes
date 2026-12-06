// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import {
  FlowError,
  flowHandle,
  fromHex,
  openFlow,
  referenceHandle,
  sealFlow,
  toBase64Url,
  toHex,
} from '../src/index.js';
import { loadVectors } from './vectors.js';

const V = loadVectors('flow.json');
const secret = fromHex(V.flow_secret_hex);

describe('vectors', () => {
  test('flow handle', () => {
    expect(flowHandle(secret)).toBe(V.flow_handle);
  });

  for (const c of V.cases) {
    test(`seal: ${c.name}`, () => {
      expect(toHex(sealFlow(c.state, secret, fromHex(c.nonce_hex)))).toBe(c.blob_hex);
    });
    test(`open: ${c.name}`, () => {
      expect(openFlow(fromHex(c.blob_hex), secret)).toEqual(c.state);
    });
  }

  for (const c of V.reference.cases) {
    test(`reference handle: ${c.driver}`, () => {
      expect(referenceHandle(fromHex(V.reference.key_hex), c.driver, c.reference)).toBe(c.handle);
    });
  }
});

describe('flow', () => {
  const state = { subject: 'email:anna@example.org', step: 'method' };

  test('the handle is not the secret and does not contain it', () => {
    const h = flowHandle(secret);
    expect(h).not.toBe(toBase64Url(secret));
    expect(h).not.toContain(toBase64Url(secret).slice(0, 16));
  });

  test('a wrong secret fails to open', () => {
    const blob = sealFlow(state, secret);
    expect(() => openFlow(blob, new Uint8Array(32))).toThrow(FlowError);
  });

  test('tampering fails to open', () => {
    const blob = sealFlow(state, secret);
    blob[30] = (blob[30] ?? 0) ^ 1;
    expect(() => openFlow(blob, secret)).toThrow(FlowError);
    expect(() => openFlow(new Uint8Array(10), secret)).toThrow(FlowError);
  });

  test('the sealed length does not give away the address length', () => {
    const a = sealFlow({ ...state, subject: 'email:a@example.org' }, secret);
    const b = sealFlow({ ...state, subject: `email:${'a'.repeat(60)}@example.org` }, secret);
    expect(a.length).toBe(b.length);
    expect((a.length - 41) % 256).toBe(0);
  });

  test('the address is not visible in the sealed blob', () => {
    const blob = sealFlow(state, secret);
    expect(Buffer.from(blob).includes(Buffer.from('anna'))).toBe(false);
  });

  test('random nonce by default', () => {
    expect(toHex(sealFlow(state, secret))).not.toBe(toHex(sealFlow(state, secret)));
  });

  test('bad secrets and non-JSON state throw', () => {
    expect(() => flowHandle(new Uint8Array(16))).toThrow(FlowError);
    expect(() => sealFlow(state, new Uint8Array(31))).toThrow(FlowError);
    expect(() => sealFlow(undefined, secret)).toThrow(FlowError);
  });

  test('reference handles separate drivers and refuse bad input', () => {
    const k = fromHex(V.reference.key_hex);
    const [a, b] = V.reference.cases;
    expect(a.handle).not.toBe(b.handle);
    expect(() => referenceHandle(new Uint8Array(16), 'yoti', 'x')).toThrow(FlowError);
    expect(() => referenceHandle(k, 'Yoti', 'x')).toThrow(FlowError);
    expect(() => referenceHandle(k, 'yoti', '')).toThrow(FlowError);
  });
});
