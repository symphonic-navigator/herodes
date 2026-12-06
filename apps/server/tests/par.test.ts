// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 5.4: the pushed request (DAC 5.1) and `start` (DAC 5.2).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { CompactSign, importJWK } from 'jose';
import { csp } from '../src/pages/render.js';
import {
  browser,
  type Harness,
  ISSUER,
  ORIGIN,
  RETURN_URI,
  specJson,
  startFlow,
  startHarness,
  VECTOR_NOW,
  vectorKeys,
} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const ENDPOINT = { request: 'par', redeem: 'token', lookup: 'lookup', delete: 'delete' } as const;
const FIELD = {
  request: 'request',
  redeem: 'assertion',
  lookup: 'request',
  delete: 'request',
} as const;
type Kind = keyof typeof ENDPOINT;

function post(kind: Kind, jws: string): Promise<Response> {
  return h.fetch(`${ISSUER}/dac/v1/${ENDPOINT[kind]}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ [FIELD[kind]]: jws }).toString(),
  });
}

let jtiCounter = 0;
async function signRequest(claims: Record<string, unknown>): Promise<string> {
  const key = await importJWK(vectorKeys.app.private_jwk, 'ES256');
  const now = Math.floor(h.clock.now() / 1000);
  const payload = {
    iss: 'shop',
    aud: ISSUER,
    iat: now,
    exp: now + 120,
    jti: `par-test-jti-${String(jtiCounter++).padStart(8, '0')}`,
    return_uri: RETURN_URI,
    state: 'state-0123456789abcdef',
    ...claims,
  };
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', typ: 'dac-request+jwt', kid: vectorKeys.app.kid })
    .sign(key);
}

const INVALID = '{"error":"invalid_request"}';

describe('DAC message vectors', () => {
  const vectors = specJson('messages.json') as Array<{
    name: string;
    kind: Kind;
    verdict: 'valid' | 'invalid';
    now: number;
    jws: string;
  }>;

  test('every invalid vector is refused with the same bytes', async () => {
    for (const v of vectors.filter((x) => x.verdict === 'invalid')) {
      h.clock.set(v.now * 1000);
      const res = await post(v.kind, v.jws);
      expect({ name: v.name, status: res.status }).toEqual({ name: v.name, status: 400 });
      expect(await res.text()).toBe(INVALID);
      expect(res.headers.get('content-type')).toBe('application/json');
    }
    h.clock.set(VECTOR_NOW * 1000);
  });

  test('valid requests, lookups and deletions are accepted', async () => {
    for (const v of vectors.filter((x) => x.verdict === 'valid' && x.kind !== 'redeem')) {
      h.clock.set(v.now * 1000);
      const res = await post(v.kind, v.jws);
      const want = { request: 201, lookup: 200, delete: 204, redeem: 0 }[v.kind];
      expect({ name: v.name, status: res.status }).toEqual({ name: v.name, status: want });
    }
    h.clock.set(VECTOR_NOW * 1000);
  });

  test('a valid redeem vector names no issued code and is refused', async () => {
    const v = vectors.find((x) => x.kind === 'redeem' && x.verdict === 'valid');
    const res = await post('redeem', v?.jws as string);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe(INVALID);
  });
});

describe('pushed request', () => {
  test('answers 201 with a request_uri for 60 s', async () => {
    const res = await post('request', await signRequest({}));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { request_uri: string; expires_in: number };
    expect(body.expires_in).toBe(60);
    expect(body.request_uri).toMatch(/^urn:dac:request:[A-Za-z0-9_-]{43}$/);
  });

  test('a subject with control characters is refused at par (it could never be derived)', async () => {
    for (const subject of ['account:a\u0000b', 'account:a\u001fb', 'email:a\u007f@example.org']) {
      const res = await post('request', await signRequest({ subject }));
      expect(res.status).toBe(400);
      expect(await res.text()).toBe(INVALID);
    }
    expect((await post('request', await signRequest({ subject: 'account:a b' }))).status).toBe(201);
  });

  test('an unregistered return_uri is refused, also with a trailing slash or other case (M4)', async () => {
    for (const ru of [
      `${RETURN_URI}/`,
      RETURN_URI.toUpperCase(),
      'https://shop.example.com/age/Return',
      'https://shop.example.com/age/return?x=1',
      'https://evil.example/age/return',
    ]) {
      const res = await post('request', await signRequest({ return_uri: ru }));
      expect(res.status).toBe(400);
      expect(await res.text()).toBe(INVALID);
    }
  });

  test('an unknown profile is refused', async () => {
    expect((await post('request', await signRequest({ profile: 'nope' }))).status).toBe(400);
  });

  test('a replayed jti is refused', async () => {
    const jws = await signRequest({});
    expect((await post('request', jws)).status).toBe(201);
    const again = await post('request', jws);
    expect(again.status).toBe(400);
    expect(await again.text()).toBe(INVALID);
  });

  test('a body that is not one form field is refused', async () => {
    const jws = await signRequest({});
    const send = (body: string, type = 'application/x-www-form-urlencoded') =>
      h.fetch(`${ISSUER}/dac/v1/par`, { method: 'POST', headers: { 'content-type': type }, body });
    for (const res of [
      await send(`request=${jws}&request=${jws}`),
      await send(JSON.stringify({ request: jws }), 'application/json'),
      await send(''),
    ]) {
      expect(res.status).toBe(400);
      expect(await res.text()).toBe(INVALID);
    }
  });

  test('nothing in Redis holds a subject, state or return URI in clear', async () => {
    const subject = 'email:redis-marker-7f3a@example.org';
    const state = 'state-marker-redis-91c2d';
    await startFlow(h, { subject, state });
    const keys = await h.rawRedis.keys(`${h.redisPrefix}*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const type = await h.rawRedis.type(key);
      const value =
        type === 'string'
          ? ((await h.rawRedis.getBuffer(key)) ?? Buffer.alloc(0))
          : Buffer.alloc(0);
      for (const marker of [subject, 'redis-marker-7f3a', state, 'shop.example.com']) {
        expect(key.includes(marker)).toBe(false);
        expect(value.includes(Buffer.from(marker))).toBe(false);
        expect(value.includes(Buffer.from(Buffer.from(marker).toString('base64url')))).toBe(false);
      }
    }
  });
});

describe('start', () => {
  test('shows the blocking page of the app, with the flow cookie and the page headers', async () => {
    const { start } = await startFlow(h, { subject: 'email:a@example.org' });
    expect(start.status).toBe(200);
    const html = await start.text();
    expect(html).toContain('Adults only. Not because of what&#x27;s here.');
    expect(html).toContain('There is nothing in Acme Shop that could harm anyone under 18.');
    expect(html).toContain('Back to Acme Shop');
    expect(html.toLowerCase()).not.toContain('herodes');
    expect(start.headers.get('content-security-policy')).toBe(csp('https://shop.example.com'));
    expect(start.headers.get('referrer-policy')).toBe('no-referrer');
    expect(start.headers.get('x-content-type-options')).toBe('nosniff');
    expect(start.headers.get('cache-control')).toBe('no-store');
    const cookie = start.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-f=[A-Za-z0-9_-]{43}; Secure; HttpOnly; SameSite=Lax; Path=\/$/);
    expect(cookie).not.toContain('Max-Age');
  });

  test('blocking_variant overrides the app', async () => {
    const res = await post('request', await signRequest({ blocking_variant: 'restricted' }));
    const { request_uri } = (await res.json()) as { request_uri: string };
    const page = await browser(h).get(
      `/t/acme/dac/v1/start?request_uri=${encodeURIComponent(request_uri)}`,
    );
    const html = await page.text();
    expect(html).toContain('>Adults only.</h1>');
    expect(html).toContain('We do not offer a separate version for younger users.');
  });

  test('a used request_uri shows the static page and never redirects', async () => {
    const res = await post('request', await signRequest({}));
    const { request_uri } = (await res.json()) as { request_uri: string };
    const path = `/t/acme/dac/v1/start?request_uri=${encodeURIComponent(request_uri)}`;
    expect((await browser(h).get(path)).status).toBe(200);
    const second = await browser(h).get(path);
    expect(second.status).toBe(400);
    expect(second.headers.get('location')).toBeNull();
    const html = await second.text();
    expect(html).toContain('This link has expired.');
    expect(html).not.toContain('<form');
  });

  test('a request_uri older than 60 s shows the same page', async () => {
    const res = await post('request', await signRequest({}));
    const { request_uri } = (await res.json()) as { request_uri: string };
    h.clock.advance(60_000);
    const page = await browser(h).get(
      `/t/acme/dac/v1/start?request_uri=${encodeURIComponent(request_uri)}`,
    );
    h.clock.set(VECTOR_NOW * 1000);
    expect(page.status).toBe(400);
    expect(page.headers.get('location')).toBeNull();
    expect(await page.text()).toContain('This link has expired.');
  });

  test('garbage request_uris show the same page', async () => {
    for (const ru of ['', 'urn:dac:request:short', `urn:dac:request:${'A'.repeat(43)}`, 'x']) {
      const page = await browser(h).get(
        `/t/acme/dac/v1/start?request_uri=${encodeURIComponent(ru)}`,
      );
      expect(page.status).toBe(400);
      expect(page.headers.get('location')).toBeNull();
    }
  });

  test('the start URL carries nothing but the request_uri', async () => {
    const { redirectUrl } = await h.client.startFlow({
      returnUri: RETURN_URI,
      state: 'state-0123456789abcdef',
      subject: 'email:url-marker@example.org',
    });
    const url = new URL(redirectUrl);
    expect(`${url.origin}${url.pathname}`).toBe(`${ORIGIN}/t/acme/dac/v1/start`);
    expect([...url.searchParams.keys()]).toEqual(['request_uri']);
    expect(redirectUrl).not.toContain('url-marker');
  });
});
