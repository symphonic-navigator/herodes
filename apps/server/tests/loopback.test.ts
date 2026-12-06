// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Development on loopback: a plain-http publicUrl on 127.0.0.1 works end to end
// with the reference client, which allows http issuers only there too.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { seconds } from '@herodes/core';
import { createDacClient, MemoryJtiStore } from '@herodes/dac-client';
import { CompactSign, importJWK } from 'jose';
import { type Harness, startHarness, vectorKeys } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    edit: (c) => {
      c.publicUrl = 'http://127.0.0.1:8080';
    },
  });
});
afterAll(async () => {
  await h.stop();
});

test('a loopback http issuer accepts its own requests and still refuses another audience', async () => {
  const now = () => seconds(h.clock);
  const client = (issuer: string) =>
    createDacClient({
      issuer,
      appId: 'shop',
      privateJwk: vectorKeys.app.private_jwk,
      kid: vectorKeys.app.kid,
      jtiStore: new MemoryJtiStore({ now }),
      fetch: ((url: string, init?: RequestInit) => h.fetch(url, init)) as typeof fetch,
      now,
    });
  const ok = client('http://127.0.0.1:8080/t/acme');
  const { redirectUrl } = await ok.startFlow({
    returnUri: 'https://shop.example.com/age/return',
    state: 'state-0123456789abcdef',
    subject: 'email:loop@example.org',
  });
  expect(redirectUrl.startsWith('http://127.0.0.1:8080/t/acme/dac/v1/start?request_uri=')).toBe(
    true,
  );
  expect(await ok.lookup('email:loop@example.org')).toBe('not_confirmed');
  // Signed for the https issuer of the same name: a different audience.
  const t = now();
  const payload = {
    iss: 'shop',
    aud: 'https://127.0.0.1:8080/t/acme',
    iat: t,
    exp: t + 120,
    jti: 'loopback-wrong-aud-1',
    subject: 'email:loop@example.org',
  };
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', typ: 'dac-lookup+jwt', kid: vectorKeys.app.kid })
    .sign(await importJWK(vectorKeys.app.private_jwk, 'ES256'));
  const res = await h.fetch('http://127.0.0.1:8080/t/acme/dac/v1/lookup', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request: jws }).toString(),
  });
  expect(res.status).toBe(400);
});
