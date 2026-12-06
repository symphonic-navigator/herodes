// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 5.6: codes and the token endpoint (DAC 5.3, 5.4, 6; spec 3.2).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { CompactSign, importJWK } from 'jose';
import {
  codeFrom,
  type Harness,
  ISSUER,
  RETURN_URI,
  startFlow,
  startHarness,
  testKeys,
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

/** Runs a vouched flow to its end and returns the code, without redeeming it. */
async function codeFor(
  subject: string,
  method: string | null,
): Promise<{ code: string; requestJti: string; state: string }> {
  const run = await startFlow(h, { subject });
  let res = await run.b.post('/t/acme/f/continue');
  if (method) {
    res = await run.b.post('/t/acme/f/method', { method });
    res = await run.b.get(res.headers.get('location') as string);
    res = await run.b.get(res.headers.get('location') as string);
  }
  if (res.status !== 303) res = await run.b.post('/t/acme/f/back');
  const code = codeFrom(res);
  if (!code) throw new Error('no code');
  return { code, requestJti: run.requestJti, state: run.state };
}

let n = 0;
async function redeemRaw(code: string, app: 'shop' | 'other' = 'shop'): Promise<Response> {
  const k = await testKeys();
  const jwk = app === 'shop' ? vectorKeys.app.private_jwk : k.other.privateJwk;
  const kid = app === 'shop' ? vectorKeys.app.kid : 'other-1';
  const now = Math.floor(h.clock.now() / 1000);
  const payload = {
    iss: app,
    aud: ISSUER,
    iat: now,
    exp: now + 120,
    jti: `token-test-${String(n++).padStart(10, '0')}`,
    code,
  };
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', typ: 'dac-redeem+jwt', kid })
    .sign(await importJWK(jwk, 'ES256'));
  return h.fetch(`${ISSUER}/dac/v1/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ assertion: jws }).toString(),
  });
}

describe('codes', () => {
  test('a code is redeemed once; the second redemption is refused', async () => {
    const c = await codeFor('email:once@example.org', 'mock:pass');
    expect(await h.client.redeem(c.code, c)).toBe('confirmed');
    const err = await h.client.redeem(c.code, c).catch((e) => e);
    expect(err.status).toBe(400);
  });

  test('a code presented by another app is refused and stays valid for its own', async () => {
    const c = await codeFor('email:other@example.org', 'mock:pass');
    const res = await redeemRaw(c.code, 'other');
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('{"error":"invalid_request"}');
    expect(await h.client.redeem(c.code, c)).toBe('confirmed');
  });

  test('a code is valid for 60 seconds', async () => {
    const c = await codeFor('email:late@example.org', null);
    h.clock.advance(60_000);
    const res = await redeemRaw(c.code);
    h.clock.set(VECTOR_NOW * 1000);
    expect(res.status).toBe(400);
  });

  test('the return carries only the code, appended to the registered return URI', async () => {
    const run = await startFlow(h, { subject: 'email:shape@example.org' });
    const res = await run.b.post('/t/acme/f/back');
    const loc = new URL(res.headers.get('location') as string);
    expect(`${loc.origin}${loc.pathname}`).toBe(RETURN_URI);
    expect([...loc.searchParams.keys()]).toEqual(['code']);
  });
});

describe('uniform exits (M1)', () => {
  test('confirmed, not old enough, aborted, failed and blocked: same status, headers and size', async () => {
    const ends = [
      await codeFor('email:m1-yes@example.org', 'mock:pass'),
      await codeFor('email:m1-no@example.org', 'mock:fail'),
      await codeFor('email:m1-abort@example.org', null),
      await codeFor('email:m1-err@example.org', 'mock:error'),
      await codeFor('email:m1-no@example.org', null), // blocked now
    ];
    const answers: Array<{ status: number; headers: string; body: string }> = [];
    for (const e of ends) {
      const res = await redeemRaw(e.code);
      answers.push({
        status: res.status,
        headers: JSON.stringify([...res.headers.entries()].filter(([k]) => k !== 'date').sort()),
        body: await res.text(),
      });
    }
    for (const a of answers) {
      expect(a.status).toBe(200);
      expect(a.headers).toBe(answers[0]?.headers as string);
    }
    // Every answer has its own request's state of the same length, so the sizes match too.
    expect(new Set(answers.map((a) => a.body.length)).size).toBe(1);
    const results = answers.map(
      (a) => JSON.parse(Buffer.from(a.body.split('.')[1] as string, 'base64url').toString()).result,
    );
    expect(results).toEqual([
      'confirmed',
      'not_confirmed',
      'not_confirmed',
      'not_confirmed',
      'not_confirmed',
    ]);
  });

  test('the token endpoint answers after its floor, whatever the outcome', async () => {
    const valid = await codeFor('email:floor@example.org', 'mock:pass');
    const timings: number[] = [];
    for (const code of [valid.code, valid.code, 'A'.repeat(43), 'garbage']) {
      const t = performance.now();
      await redeemRaw(code);
      timings.push(performance.now() - t);
    }
    for (const t of timings) expect(t).toBeGreaterThanOrEqual(149);
  });
});
