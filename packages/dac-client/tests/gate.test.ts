// SPDX-License-Identifier: MIT
//
// Gate policy (brief 3.2a) and the key generation CLI.

import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { CompactSign, compactVerify, importJWK, type JWK } from 'jose';
import { DacUsageError, gateDecision, generateAppKey } from '../src/index';

const DAY = 86_400;
const T0 = 1_796_558_400;

describe('gateDecision', () => {
  const signup = { mode: 'signup', graceDays: 0 } as const;
  const existing = { mode: 'existing', graceDays: 30 } as const;

  test('signup, unconfirmed: check', () => {
    expect(gateDecision({}, signup, T0)).toBe('check');
    expect(gateDecision({ gateStartedAt: T0 }, { mode: 'signup', graceDays: 30 }, T0)).toBe(
      'check',
    );
  });

  test('confirmed: allow, whatever the mode', () => {
    expect(gateDecision({ confirmedAt: T0 - DAY }, signup, T0)).toBe('allow');
    expect(gateDecision({ confirmedAt: T0, gateStartedAt: 0 }, existing, T0 + 999 * DAY)).toBe(
      'allow',
    );
  });

  test('existing within grace: allow', () => {
    expect(gateDecision({ gateStartedAt: T0 }, existing, T0)).toBe('allow');
    expect(gateDecision({ gateStartedAt: T0 }, existing, T0 + 30 * DAY - 1)).toBe('allow');
  });

  test('existing at grace end: check', () => {
    expect(gateDecision({ gateStartedAt: T0 }, existing, T0 + 30 * DAY)).toBe('check');
    expect(gateDecision({ gateStartedAt: T0 }, existing, T0 + 31 * DAY)).toBe('check');
  });

  test('existing without a grace start, or with no grace: check', () => {
    expect(gateDecision({}, existing, T0)).toBe('check');
    expect(gateDecision({ gateStartedAt: T0 }, { mode: 'existing', graceDays: 0 }, T0)).toBe(
      'check',
    );
  });

  test('a stored null is never a time', () => {
    expect(gateDecision({ confirmedAt: null }, signup, T0)).toBe('check');
    expect(gateDecision({ confirmedAt: null, gateStartedAt: null }, existing, T0)).toBe('check');
    expect(gateDecision({ confirmedAt: '1' as unknown as number }, signup, T0)).toBe('check');
  });

  test('a nonsensical policy throws', () => {
    expect(() => gateDecision({}, { mode: 'existing', graceDays: -1 }, T0)).toThrow(RangeError);
    expect(() => gateDecision({}, { mode: 'existing', graceDays: Number.NaN }, T0)).toThrow(
      RangeError,
    );
    expect(() => gateDecision({}, { mode: 'later' as 'signup', graceDays: 1 }, T0)).toThrow(
      RangeError,
    );
  });
});

async function signsAndVerifies(privateJwk: JWK, publicJwk: JWK) {
  const jws = await new CompactSign(new TextEncoder().encode('{"x":1}'))
    .setProtectedHeader({ alg: 'ES256', kid: publicJwk.kid })
    .sign(await importJWK(privateJwk, 'ES256'));
  const { payload } = await compactVerify(jws, await importJWK(publicJwk, 'ES256'));
  return new TextDecoder().decode(payload);
}

describe('generateAppKey', () => {
  test('the generated key verifies a signature made with it', async () => {
    const { privateJwk, publicJwk } = await generateAppKey('shop-2026-12');
    expect(publicJwk).toMatchObject({
      kty: 'EC',
      crv: 'P-256',
      kid: 'shop-2026-12',
      alg: 'ES256',
      use: 'sig',
    });
    expect(publicJwk).not.toHaveProperty('d');
    expect(typeof privateJwk.d).toBe('string');
    expect(await signsAndVerifies(privateJwk, publicJwk)).toBe('{"x":1}');
  });

  test('rejects a bad kid', async () => {
    await expect(generateAppKey('')).rejects.toBeInstanceOf(DacUsageError);
    await expect(generateAppKey('a b')).rejects.toBeInstanceOf(DacUsageError);
  });
});

describe('dac-client CLI', () => {
  const cli = join(import.meta.dir, '../src/cli.ts');
  const run = (...args: string[]) => Bun.spawnSync(['bun', cli, ...args]);

  test('generate-app-key prints a working key pair as JSON', async () => {
    const r = run('generate-app-key', '--kid', 'shop-1');
    expect(r.exitCode).toBe(0);
    const { privateJwk, publicJwk } = JSON.parse(r.stdout.toString());
    expect(publicJwk.kid).toBe('shop-1');
    expect(await signsAndVerifies(privateJwk, publicJwk)).toBe('{"x":1}');
  });

  test('wrong usage exits 2 and prints nothing on stdout', () => {
    for (const args of [[], ['generate-app-key'], ['generate-app-key', '--kid', 'a b'], ['nope']]) {
      const r = run(...args);
      expect(r.exitCode).toBe(2);
      expect(r.stdout.toString()).toBe('');
    }
  });
});
