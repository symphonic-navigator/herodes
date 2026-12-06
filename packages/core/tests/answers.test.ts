// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import { MemoryJtiStore, staticJwks, verifyAnswer } from '@herodes/dac-client';
import { exportJWK, generateKeyPair } from 'jose';
import { activeSigningKey, loadSigningKeys, publicJwks, signAnswer } from '../src/index.js';

async function keySet(states: Array<{ kid: string; state: string; retiredAt?: number }>) {
  const keys = [];
  for (const s of states) {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const { kty, crv, x, y, d } = await exportJWK(privateKey);
    keys.push({ kty, crv, x, y, d, ...s });
  }
  return loadSigningKeys(JSON.stringify(keys));
}

const ISSUER = 'https://age.example.org/t/acme';
const NOW = 1796558400;

describe('signing keys and JWKS (S5)', () => {
  test('next is published but never signs; retired leaves 10 minutes after retiring', async () => {
    const set = await keySet([
      { kid: 'next', state: 'next' },
      { kid: 'active', state: 'active' },
      { kid: 'old', state: 'retired', retiredAt: NOW },
    ]);
    expect(publicJwks(set, NOW).keys.map((k) => k.kid)).toEqual(['next', 'active', 'old']);
    expect(publicJwks(set, NOW + 599).keys.map((k) => k.kid)).toEqual(['next', 'active', 'old']);
    expect(publicJwks(set, NOW + 600).keys.map((k) => k.kid)).toEqual(['next', 'active']);
    const signer = await activeSigningKey(set);
    expect(signer.kid).toBe('active');
    const jws = await signAnswer(signer, {
      iss: ISSUER,
      aud: 'shop',
      iat: NOW,
      req: 'r'.repeat(22),
      result: 'confirmed',
    });
    const header = JSON.parse(Buffer.from(jws.split('.')[0] as string, 'base64url').toString());
    expect(header).toEqual({ alg: 'ES256', typ: 'dac-answer+jwt', kid: 'active' });
  });

  test('the JWKS carries no private members', async () => {
    const set = await keySet([{ kid: 'a', state: 'active' }]);
    for (const k of publicJwks(set, NOW).keys) {
      expect(Object.keys(k).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y']);
    }
  });
});

describe('answers', () => {
  test('verify with the reference client, for both results, and have equal length', async () => {
    const set = await keySet([{ kid: 'a', state: 'active' }]);
    const signer = await activeSigningKey(set);
    const jwks = staticJwks(publicJwks(set, NOW));
    const req = 'Zk2hN1Q0b3p1m8xYq4cT1g';
    const state = 'c5d1f2e7a9b4c3d2e1f0a9b8';
    const yes = await signAnswer(signer, {
      iss: ISSUER,
      aud: 'shop',
      iat: NOW,
      req,
      state,
      result: 'confirmed',
    });
    const no = await signAnswer(signer, {
      iss: ISSUER,
      aud: 'shop',
      iat: NOW,
      req,
      state,
      result: 'not_confirmed',
    });
    expect(yes.length).toBe(no.length);
    const store = new MemoryJtiStore({ now: () => NOW });
    const expect_ = { issuer: ISSUER, appId: 'shop', req, state };
    expect(await verifyAnswer(yes, expect_, jwks, store, NOW)).toBe('confirmed');
    expect(await verifyAnswer(no, expect_, jwks, store, NOW)).toBe('not_confirmed');
    // Lookup answers carry no state and also have equal length.
    const ly = await signAnswer(signer, {
      iss: ISSUER,
      aud: 'shop',
      iat: NOW,
      req,
      result: 'confirmed',
    });
    const ln = await signAnswer(signer, {
      iss: ISSUER,
      aud: 'shop',
      iat: NOW,
      req,
      result: 'not_confirmed',
    });
    expect(ly.length).toBe(ln.length);
    expect(await verifyAnswer(ly, { issuer: ISSUER, appId: 'shop', req }, jwks, store, NOW)).toBe(
      'confirmed',
    );
  });

  test('carry exactly the claims of DAC 5.6, exp = iat + 300, jti of 22 characters', async () => {
    const set = await keySet([{ kid: 'a', state: 'active' }]);
    const jws = await signAnswer(await activeSigningKey(set), {
      iss: ISSUER,
      aud: 'shop',
      iat: NOW,
      req: 'Zk2hN1Q0b3p1m8xYq4cT1g',
      state: 'c5d1f2e7a9b4c3d2e1f0a9b8',
      result: 'confirmed',
    });
    const p = JSON.parse(Buffer.from(jws.split('.')[1] as string, 'base64url').toString());
    expect(Object.keys(p)).toEqual(['iss', 'aud', 'iat', 'exp', 'jti', 'req', 'state', 'result']);
    expect(p.exp - p.iat).toBe(300);
    expect(p.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});
