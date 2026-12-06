// SPDX-License-Identifier: MIT
//
// The example app's own guards, without a service: cross-site form posts are
// refused, and pages forbid framing.

import { describe, expect, test } from 'bun:test';
import { generateAppKey } from '@herodes/dac-client';
import { createExampleApp } from '../src';

const app = createExampleApp({
  publicUrl: 'http://localhost:3000',
  issuer: 'https://age.example.org/t/acme',
  signup: {
    appId: 'example-signup',
    kid: 's-1',
    privateJwk: (await generateAppKey('s-1')).privateJwk,
  },
  existing: {
    appId: 'example-existing',
    kid: 'e-1',
    privateJwk: (await generateAppKey('e-1')).privateJwk,
  },
  fetch: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
});

const post = (headers: Record<string, string>) =>
  app.fetch(
    new Request('http://localhost:3000/signin', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: 'username=someone',
    }),
  );

describe('example app guards', () => {
  test('a cross-site form post is refused before anything happens', async () => {
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example.org' })).status).toBe(403);
  });

  test('a same-origin post goes on (here to the unavailable service)', async () => {
    expect((await post({ 'sec-fetch-site': 'same-origin', origin: 'null' })).status).toBe(503);
  });

  test('pages forbid framing and allow forms only to the app and the service', async () => {
    const res = await app.fetch(new Request('http://localhost:3000/'));
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://age.example.org");
  });
});
