// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import { argon2id } from 'hash-wasm';
import {
  ARGON2_V1,
  argon2Salt,
  deriveKeys,
  FormatInputError,
  fromHex,
  identifierInput,
  scopeFor,
  toHex,
} from '../src/index.js';
import { loadVectors } from './vectors.js';

const V = loadVectors('derive.json');

describe('vectors', () => {
  test('argon2 parameters match ARGON2_V1', () => {
    expect(V.argon2).toEqual({ ...ARGON2_V1 });
  });

  for (const c of V.cases) {
    test(c.name, async () => {
      const scope = scopeFor(c.subject, c.app_id);
      expect(scope).toBe(c.scope);
      const input = identifierInput(c.tenant, scope, c.subject);
      expect(toHex(input)).toBe(c.input_hex);
      const secret = fromHex(c.tenant_secret_hex);
      expect(toHex(argon2Salt(secret))).toBe(c.argon2_salt_hex);
      const keys = await deriveKeys(input, secret);
      expect(toHex(keys.lookupId)).toBe(c.lookup_id_hex);
      expect(toHex(keys.contentKey)).toBe(c.content_key_hex);
    });
  }
});

describe('separation', () => {
  // biome-ignore lint/suspicious/noExplicitAny: vector case
  const byName = (n: string) => V.cases.find((c: any) => c.name === n);

  test('same subject in two tenants gives different lookup ids', () => {
    expect(byName('email').lookup_id_hex).not.toBe(byName('email, other tenant').lookup_id_hex);
  });

  test('account subjects in two apps give different lookup ids', () => {
    expect(byName('account, app p').lookup_id_hex).not.toBe(byName('account, app q').lookup_id_hex);
  });

  test('email subjects ignore the app id', () => {
    expect(byName('email, other app (no scope)').lookup_id_hex).toBe(byName('email').lookup_id_hex);
  });

  test('lookup id and content key differ', () => {
    for (const c of V.cases) expect(c.lookup_id_hex).not.toBe(c.content_key_hex);
  });
});

describe('cross-check', () => {
  test('node:crypto argon2 equals hash-wasm (an independent implementation)', async () => {
    const { argon2Sync } = await import('node:crypto');
    for (const c of V.cases) {
      const input = fromHex(c.input_hex);
      const salt = fromHex(c.argon2_salt_hex);
      const wasm = await argon2id({
        password: input,
        salt,
        parallelism: ARGON2_V1.p,
        iterations: ARGON2_V1.t,
        memorySize: ARGON2_V1.m,
        hashLength: ARGON2_V1.len,
        outputType: 'binary',
      });
      const native = argon2Sync('argon2id', {
        message: input,
        nonce: salt,
        parallelism: ARGON2_V1.p,
        passes: ARGON2_V1.t,
        memory: ARGON2_V1.m,
        tagLength: ARGON2_V1.len,
      });
      expect(toHex(wasm)).toBe(toHex(new Uint8Array(native)));
    }
  });
});

describe('inputs', () => {
  const secret = new Uint8Array(32);
  const input = identifierInput('acme', '', 'email:anna@example.org');
  const small = { m: 8, t: 1, p: 1, len: 32 };

  test('a tenant secret that is not 32 bytes throws', async () => {
    await expect(deriveKeys(input, new Uint8Array(31), small)).rejects.toThrow(RangeError);
    await expect(deriveKeys(input, new Uint8Array(33), small)).rejects.toThrow(RangeError);
    await expect(deriveKeys(input, secret, small)).resolves.toBeDefined();
  });

  test('scope is the app id only for account subjects', () => {
    expect(scopeFor('account:42', 'shop')).toBe('shop');
    expect(scopeFor('email:a@example.org', 'shop')).toBe('');
    expect(scopeFor('github:1', 'shop')).toBe('');
    expect(() => scopeFor('account:42', 'Shop')).toThrow(FormatInputError);
  });

  test('identifier input refuses what can never be valid', () => {
    expect(() => identifierInput('Acme', '', 'email:a@example.org')).toThrow(FormatInputError);
    expect(() => identifierInput('', '', 'email:a@example.org')).toThrow(FormatInputError);
    expect(() => identifierInput('acme', '', '')).toThrow(FormatInputError);
    expect(() => identifierInput('acme', '', 'email:a\0b@example.org')).toThrow(FormatInputError);
    expect(() => identifierInput('acme', '', 'account:42')).toThrow(FormatInputError);
    expect(() => identifierInput('acme', 'shop', 'email:a@example.org')).toThrow(FormatInputError);
    expect(() => identifierInput('acme', 'sh\0p', 'account:42')).toThrow(FormatInputError);
  });

  test('derivation is deterministic and depends on the secret', async () => {
    const a = await deriveKeys(input, secret, small);
    const b = await deriveKeys(input, secret, small);
    const other = new Uint8Array(32).fill(1);
    const c = await deriveKeys(input, other, small);
    expect(toHex(a.lookupId)).toBe(toHex(b.lookupId));
    expect(toHex(a.lookupId)).not.toBe(toHex(c.lookupId));
  });
});
