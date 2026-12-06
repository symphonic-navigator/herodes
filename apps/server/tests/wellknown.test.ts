// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type Harness, ORIGIN, startHarness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

describe('metadata and JWKS (DAC 4.2)', () => {
  test('metadata equals the DAC 4.2 example for tenant acme', async () => {
    const res = await h.fetch(`${ORIGIN}/.well-known/dac/t/acme`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toEqual({
      issuer: 'https://age.example.org/t/acme',
      dac_versions: ['1'],
      jwks_uri: 'https://age.example.org/.well-known/dac/t/acme/jwks.json',
      pushed_request_endpoint: 'https://age.example.org/t/acme/dac/v1/par',
      start_endpoint: 'https://age.example.org/t/acme/dac/v1/start',
      token_endpoint: 'https://age.example.org/t/acme/dac/v1/token',
      lookup_endpoint: 'https://age.example.org/t/acme/dac/v1/lookup',
      delete_endpoint: 'https://age.example.org/t/acme/dac/v1/delete',
    });
  });

  test('the JWKS has the active key and no private members', async () => {
    const res = await h.fetch(`${ORIGIN}/.well-known/dac/t/acme/jwks.json`);
    const body = (await res.json()) as { keys: Record<string, string>[] };
    expect(body.keys.map((k) => k.kid)).toEqual(['acme-2026-12']);
    for (const k of body.keys)
      expect(Object.keys(k).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y']);
  });

  test('an unknown tenant gets the one static 404, everywhere', async () => {
    const paths = [
      ['GET', '/.well-known/dac/t/nope'],
      ['GET', '/.well-known/dac/t/nope/jwks.json'],
      ['POST', '/t/nope/dac/v1/par'],
      ['POST', '/t/nope/dac/v1/token'],
      ['POST', '/t/nope/dac/v1/lookup'],
      ['POST', '/t/nope/dac/v1/delete'],
      ['GET', '/t/nope/dac/v1/start?request_uri=x'],
      ['GET', '/t/nope/f'],
      ['GET', '/t/nope/drivers/mock/complete'],
      ['GET', '/t/acme/drivers/nope/complete'],
    ];
    for (const [method, path] of paths) {
      const res = await h.fetch(`${ORIGIN}${path}`, { method });
      expect(res.status).toBe(404);
      expect(await res.text()).toBe('Not Found\n');
    }
  });
});

describe('mock driver gate', () => {
  test('without HERODES_ENABLE_MOCK_DRIVER a configuration naming mock is refused', async () => {
    const { loadConfig, ConfigError } = await import('@herodes/core');
    const { stringify } = await import('yaml');
    const { driverRegistry } = await import('../src/drivers.js');
    const { baseConfig, baseEnv } = await import('./harness.js');
    const text = stringify(await baseConfig());
    const env = await baseEnv();
    expect(() => loadConfig(text, env, driverRegistry({}))).toThrow(ConfigError);
    expect(() =>
      loadConfig(text, env, driverRegistry({ HERODES_ENABLE_MOCK_DRIVER: 'true' })),
    ).not.toThrow();
  });
});
