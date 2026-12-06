// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 5.7: lookup (DAC 5.5, 7) and API deletion (DAC 5.7).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { CompactSign, importJWK } from 'jose';
import { type Harness, ISSUER, startHarness, vectorKeys, vouchedFlow } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
  await vouchedFlow(h, 'email:adult@example.org', 'mock:pass');
  await vouchedFlow(h, 'email:minor@example.org', 'mock:fail');
});
afterAll(async () => {
  await h.stop();
});

let n = 0;
async function signed(typ: string, subject: string): Promise<{ jws: string; jti: string }> {
  const now = Math.floor(h.clock.now() / 1000);
  const jti = `lookup-test-${String(n++).padStart(10, '0')}`;
  const payload = { iss: 'shop', aud: ISSUER, iat: now, exp: now + 120, jti, subject };
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', typ, kid: vectorKeys.app.kid })
    .sign(await importJWK(vectorKeys.app.private_jwk, 'ES256'));
  return { jws, jti };
}

async function lookupRaw(subject: string): Promise<{ res: Response; jti: string }> {
  const { jws, jti } = await signed('dac-lookup+jwt', subject);
  const res = await h.fetch(`${ISSUER}/dac/v1/lookup`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request: jws }).toString(),
  });
  return { res, jti };
}

const payloadOf = (jws: string) =>
  JSON.parse(Buffer.from(jws.split('.')[1] as string, 'base64url').toString()) as Record<
    string,
    unknown
  >;

describe('lookup', () => {
  test('confirmed, blocked and unknown give answers of equal length, req = the lookup jti, no state', async () => {
    const bodies: string[] = [];
    for (const subject of [
      'email:adult@example.org',
      'email:minor@example.org',
      'email:nobody@example.org',
    ]) {
      const { res, jti } = await lookupRaw(subject);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/jwt');
      const body = await res.text();
      const p = payloadOf(body);
      expect(p.req).toBe(jti);
      expect('state' in p).toBe(false);
      bodies.push(body);
    }
    expect(new Set(bodies.map((b) => b.length)).size).toBe(1);
    expect(bodies.map((b) => payloadOf(b).result)).toEqual([
      'confirmed',
      'not_confirmed',
      'not_confirmed',
    ]);
  });

  test('takes the same time for confirmed, blocked and unknown (30 runs, within 20 ms)', async () => {
    const subjects = [
      'email:adult@example.org',
      'email:minor@example.org',
      'email:nobody@example.org',
    ];
    const times: number[][] = [[], [], []];
    for (let i = 0; i < 30; i++) {
      for (const [j, subject] of subjects.entries()) {
        const { jws } = await signed('dac-lookup+jwt', subject);
        const t = performance.now();
        await h.fetch(`${ISSUER}/dac/v1/lookup`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ request: jws }).toString(),
        });
        times[j]?.push(performance.now() - t);
      }
    }
    const means = times.map((ts) => ts.reduce((a, b) => a + b, 0) / ts.length);
    for (const m of means) expect(m).toBeGreaterThanOrEqual(250);
    expect(Math.max(...means) - Math.min(...means)).toBeLessThan(20);
  }, 120_000);

  test('an account: subject confirmed in one app is not_confirmed for another', async () => {
    await vouchedFlow(h, 'account:x', 'mock:pass');
    expect(await h.client.lookup('account:x')).toBe('confirmed');
    expect(await h.otherClient.lookup('account:x')).toBe('not_confirmed');
    // An email subject is shared across the tenant's apps.
    expect(await h.otherClient.lookup('email:adult@example.org')).toBe('confirmed');
  });
});

describe('delete', () => {
  test('answers 204 whether or not a record existed; then the lookup is not_confirmed', async () => {
    await vouchedFlow(h, 'email:forget@example.org', 'mock:pass');
    expect(await h.client.lookup('email:forget@example.org')).toBe('confirmed');
    const t = performance.now();
    await h.client.delete('email:forget@example.org');
    expect(performance.now() - t).toBeGreaterThanOrEqual(249);
    expect(await h.client.lookup('email:forget@example.org')).toBe('not_confirmed');
    await h.client.delete('email:never-there@example.org');
    const { jws } = await signed('dac-delete+jwt', 'email:never-there@example.org');
    const res = await h.fetch(`${ISSUER}/dac/v1/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request: jws }).toString(),
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  test('deleting a block lets the person try again at once', async () => {
    await vouchedFlow(h, 'email:unblock@example.org', 'mock:fail');
    await h.client.delete('email:unblock@example.org');
    const again = await vouchedFlow(h, 'email:unblock@example.org', 'mock:pass');
    expect(again.result).toBe('confirmed');
  });

  test("an account: delete in another app leaves this app's record alone", async () => {
    await vouchedFlow(h, 'account:keep', 'mock:pass');
    await h.otherClient.delete('account:keep');
    expect(await h.client.lookup('account:keep')).toBe('confirmed');
  });
});
