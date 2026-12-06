// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The no-leak test (S7, CLAUDE.md rule 2). A whole flow with marker values:
// fails if any marker appears in what the server printed, in any MongoDB
// document outside the ciphertext `c`, or in any Redis key or value, at any
// point of the flow. It stays green from here on.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  browser,
  codeFrom,
  type Harness,
  ISSUER,
  lastMailedCode,
  startFlow,
  startHarness,
  vouchedFlow,
} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const SUBJECT = 'email:leak-marker-5be1c0@example.org';
const STATE = 'state-leak-marker-9d02e7aa';
const markers = new Set<string>([
  SUBJECT,
  'leak-marker-5be1c0',
  STATE,
  'shop.example.com/age/return',
]);

function forms(m: string): string[] {
  return [
    m,
    Buffer.from(m).toString('base64url'),
    Buffer.from(m).toString('base64'),
    Buffer.from(m).toString('hex'),
  ];
}

async function redisDump(): Promise<string[]> {
  const out: string[] = [];
  for (const key of await h.rawRedis.keys(`${h.redisPrefix}*`)) {
    out.push(key);
    if ((await h.rawRedis.type(key)) === 'string') {
      out.push(((await h.rawRedis.getBuffer(key)) ?? Buffer.alloc(0)).toString('latin1'));
    }
  }
  return out;
}

async function mongoDump(): Promise<string[]> {
  const out: string[] = [];
  for (const { name } of await h.db.listCollections().toArray()) {
    for (const doc of await h.db.collection(name).find({}).toArray()) {
      const { c: _c, ...rest } = doc;
      out.push(name, JSON.stringify(rest));
      for (const v of Object.values(rest)) {
        if (v && typeof v === 'object' && 'buffer' in v)
          out.push(Buffer.from((v as { buffer: Uint8Array }).buffer).toString('latin1'));
      }
    }
  }
  return out;
}

async function assertClean(where: string): Promise<void> {
  const haystacks = [h.output(), ...(await redisDump()), ...(await mongoDump())];
  for (const m of markers) {
    for (const f of forms(m)) {
      for (const s of haystacks) {
        if (s.includes(f)) throw new Error(`marker found (${where})`);
      }
    }
  }
}

describe('no leak (S7)', () => {
  test('no marker in output, MongoDB (outside c) or Redis, at any step of a whole flow', async () => {
    const run = await startFlow(h, { subject: SUBJECT, state: STATE });
    markers.add(run.requestJti);
    const flowSecret = run.b.cookie().split('=')[1] ?? '';
    expect(flowSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    markers.add(flowSecret);
    const requestUri = new URL(run.redirectUrl).searchParams.get('request_uri') ?? '';
    expect(requestUri).toStartWith('urn:dac:request:');
    markers.add(requestUri);
    markers.add(requestUri.slice('urn:dac:request:'.length));
    await assertClean('after start');

    await run.b.post('/t/acme/f/continue');
    await assertClean('after derivation');

    let res = await run.b.post('/t/acme/f/method', { method: 'mock:slow' });
    const complete = res.headers.get('location') as string;
    const reference = new URL(complete).searchParams.get('ref') as string;
    markers.add(reference);
    await assertClean('after hand-over');

    await run.b.get(complete);
    await run.b.get('/t/acme/f/return'); // waiting
    await Bun.sleep(400);
    await assertClean('after the outcome was deposited');

    res = await run.b.get('/t/acme/f/return');
    const code = codeFrom(res) as string;
    markers.add(code);
    await assertClean('with a code waiting');

    expect(await h.client.redeem(code, run)).toBe('confirmed');
    expect(await h.client.lookup(SUBJECT)).toBe('confirmed');
    await h.client.delete(SUBJECT);
    await assertClean('at the end');
  });

  test('email confirmation: no address or code anywhere but the sealed flow and the mail', async () => {
    const address = 'mail-marker-41d7aa@example.org';
    markers.add(address);
    markers.add('mail-marker-41d7aa');
    const run = await startFlow(h, { state: `${STATE}-mail` });
    markers.add(run.requestJti);
    await run.b.post('/t/acme/f/continue');
    h.failMail(true);
    await run.b.post('/t/acme/f/email', { email: address });
    h.failMail(false);
    await assertClean('after a failed send');
    await run.b.post('/t/acme/f/email', { email: address });
    const mailed = lastMailedCode(h, address) as string;
    markers.add(mailed);
    await assertClean('with a code sent');
    await run.b.post('/t/acme/f/code', { code: mailed === '000000' ? '000001' : '000000' });
    await run.b.post('/t/acme/f/code', { code: mailed });
    await assertClean('after the code');
    const res = await run.b.post('/t/acme/f/back');
    const code = codeFrom(res) as string;
    markers.add(code);
    expect(await h.client.redeem(code, run)).toBe('not_confirmed');
    await assertClean('at the end of the mail flow');
  });

  test('deletion page and rate limits: no address, client address or code anywhere', async () => {
    const address = 'delete-marker-7c31e2@example.org';
    const client = '203.0.113.177';
    for (const m of [address, 'delete-marker-7c31e2', client]) markers.add(m);
    expect((await vouchedFlow(h, `email:${address}`, 'mock:pass')).result).toBe('confirmed');
    const b = browser(h, client);
    await b.get('/t/acme/delete');
    await b.post('/t/acme/delete/email', { email: address });
    const secret = b.cookie().split('=')[1] ?? '';
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    markers.add(secret);
    const mailed = lastMailedCode(h, address) as string;
    markers.add(mailed);
    await assertClean('with a deletion code sent');
    await b.post('/t/acme/delete/code', { code: mailed === '000000' ? '000001' : '000000' });
    await b.post('/t/acme/delete/code', { code: mailed });
    await assertClean('after the deletion');
    expect(await h.client.lookup(`email:${address}`)).toBe('not_confirmed');
  });

  test('refused messages and errors print nothing of the request', async () => {
    await h.fetch(`${ISSUER}/dac/v1/par`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `request=${encodeURIComponent(`leak-marker-5be1c0.${STATE}.x`)}`,
    });
    await h.fetch(
      `${ISSUER}/dac/v1/start?request_uri=${encodeURIComponent(`urn:dac:request:${SUBJECT}`)}`,
    );
    await h.fetch(`${ISSUER}/f/method`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `__Host-f=${STATE}` },
      body: `method=${encodeURIComponent(SUBJECT)}`,
    });
    await assertClean('after refusals');
  });
});
