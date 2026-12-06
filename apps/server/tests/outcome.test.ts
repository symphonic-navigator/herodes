// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 5.6: driver callbacks and the outcome deposit (Review Focus 1 and 3).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Outcome } from '@herodes/core';
import { codeFrom, type FlowRun, type Harness, startFlow, startHarness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

const records = () => h.db.collection('records_acme').countDocuments();

/** Starts a vouched flow and chooses `method`; returns the mock's completion URL. */
async function handOver(subject: string, method: string): Promise<FlowRun & { complete: string }> {
  const run = await startFlow(h, { subject });
  await run.b.post('/t/acme/f/continue');
  const res = await run.b.post('/t/acme/f/method', { method });
  expect(res.status).toBe(303);
  return { ...run, complete: res.headers.get('location') as string };
}

describe('outcome deposit', () => {
  test('webhook before return: one record, one code', async () => {
    const before = await records();
    const run = await handOver('email:before@example.org', 'mock:pass');
    const back = await run.b.get(run.complete);
    expect(back.headers.get('location')).toBe('https://age.example.org/t/acme/f/return');
    const res = await run.b.get('/t/acme/f/return');
    const code = codeFrom(res);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await h.client.redeem(code as string, run)).toBe('confirmed');
    expect(await records()).toBe(before + 1);
    // The finished flow issues no second code.
    const again = await run.b.get('/t/acme/f/return');
    expect(again.status).toBe(400);
    expect(again.headers.get('location')).toBeNull();
  });

  test('return before webhook: the waiting page until the outcome arrives', async () => {
    const before = await records();
    const run = await handOver('email:slow@example.org', 'mock:slow');
    await run.b.get(run.complete);
    const waiting = await run.b.get('/t/acme/f/return');
    expect(waiting.status).toBe(200);
    const html = await waiting.text();
    expect(html).toContain('Waiting for Test: slow…');
    expect(html).toContain('<meta http-equiv="refresh" content="5;url=/t/acme/f"/>');
    expect(await records()).toBe(before);
    await Bun.sleep(400);
    const code = codeFrom(await run.b.get('/t/acme/f/return'));
    expect(await h.client.redeem(code as string, run)).toBe('confirmed');
    expect(await records()).toBe(before + 1);
  });

  test('duplicate webhook: applied once', async () => {
    const before = await records();
    const run = await handOver('email:dup@example.org', 'mock:fail');
    await run.b.get(run.complete);
    await run.b.get(run.complete);
    const page = await run.b.get('/t/acme/f/return');
    expect(await page.text()).toContain('We couldn&#x27;t confirm');
    // A third report after the outcome joined the flow changes nothing.
    await run.b.get(run.complete);
    const reload = await run.b.get('/t/acme/f/return');
    expect(await reload.text()).toContain('We couldn&#x27;t confirm');
    // `not_adult` writes nothing without paidBlockDays (spec 5.3).
    expect(await records()).toBe(before);
    const code = codeFrom(await run.b.post('/t/acme/f/back'));
    expect(await h.client.redeem(code as string, run)).toBe('not_confirmed');
  });

  test('two tabs returning at once get one code between them', async () => {
    const run = await handOver('email:tabs@example.org', 'mock:pass');
    await run.b.get(run.complete);
    const [a, b] = await Promise.all([
      run.b.get('/t/acme/f/return'),
      run.b.get('/t/acme/f/return'),
    ]);
    const codes = [codeFrom(a), codeFrom(b)].filter((c) => c !== null);
    expect(codes.length).toBe(1);
  });

  test('a report for an unknown reference changes nothing', async () => {
    const before = await records();
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    await h.core.report(tenant, 'mock', 'no-such-reference', 'adult');
    const keys = await h.rawRedis.keys(`${h.redisPrefix}h:acme:out:*`);
    expect(keys).toEqual([]);
    expect(await records()).toBe(before);
    const res = await h.fetch(
      'https://age.example.org/t/acme/drivers/mock/complete?ref=AAAAAAAAAAAAAAAAAAAAAA',
    );
    expect(res.status).toBe(404);
  });

  test('the core refuses anything but the three outcomes at run time', async () => {
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    for (const bad of [{ age: 30 }, 'adult ', 'ADULT', 18]) {
      await expect(h.core.report(tenant, 'mock', 'r', bad as unknown as Outcome)).rejects.toThrow(
        TypeError,
      );
    }
  });
});

describe('Redis restart mid-flow (Review Focus 3)', () => {
  test('callback, page reload and redemption fail cleanly; MongoDB unchanged', async () => {
    const before = await records();
    const run = await handOver('email:flush@example.org', 'mock:pass');
    await h.flushRedis();
    // The callback reports, but the reference is gone: dropped silently.
    const cb = await run.b.get(run.complete);
    expect(cb.status).toBe(303);
    const reload = await run.b.get('/t/acme/f/return');
    expect(reload.status).toBe(400);
    expect(await reload.text()).toContain('This link has expired.');
    expect(await records()).toBe(before);
  });

  test('a code issued before the flush cannot be redeemed after it', async () => {
    const run = await handOver('email:flush2@example.org', 'mock:pass');
    await run.b.get(run.complete);
    const code = codeFrom(await run.b.get('/t/acme/f/return'));
    await h.flushRedis();
    const err = await h.client.redeem(code as string, run).catch((e) => e);
    expect(err.status).toBe(400);
    expect(err.error).toBe('invalid_request');
  });

  test('a request_uri pushed before the flush shows the expired page', async () => {
    const { redirectUrl } = await h.client.startFlow({
      returnUri: 'https://shop.example.com/age/return',
      state: 'state-0123456789abcdef',
    });
    await h.flushRedis();
    const res = await h.fetch(redirectUrl);
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('one flow, one code (concurrent requests in one browser)', () => {
  test('Back and a method choice at the same time: the flow is not brought back', async () => {
    const run = await startFlow(h, { subject: 'email:race@example.org' });
    await run.b.post('/t/acme/f/continue');
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    const cookie = run.b.cookie().split('=')[1] ?? '';
    // Both load the flow before either writes: `choose` needs more round trips,
    // so `back` finishes the flow while `choose` is still working on its copy.
    const [chosen, back] = await Promise.all([
      h.core.flows.choose(tenant, cookie, 'mock:pass', '192.0.2.1'),
      h.core.flows.back(tenant, cookie),
    ]);
    expect(back.kind).toBe('redirect');
    const codes = [back.kind === 'redirect' ? back.location : null];
    if (chosen.kind === 'redirect') {
      await run.b.get(chosen.location);
      const ret = await run.b.get('/t/acme/f/return');
      codes.push(codeFrom(ret));
    }
    expect(codes.filter((c) => c !== null).length).toBe(1);
  });

  test('only the newest attempt deposits: an earlier reference is dropped', async () => {
    const before = await records();
    const run = await startFlow(h, { subject: 'email:attempts@example.org' });
    await run.b.post('/t/acme/f/continue');
    const first = await run.b.post('/t/acme/f/method', { method: 'mock:fail' });
    const firstComplete = first.headers.get('location') as string;
    const firstRef = new URL(firstComplete).searchParams.get('ref');
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    // The first attempt fails technically, the person tries mock:pass.
    await h.core.report(tenant, 'mock', firstRef as string, 'failed');
    const failed = await run.b.get('/t/acme/f/return');
    expect(await failed.text()).toContain('That didn&#x27;t work.');
    const second = await run.b.post('/t/acme/f/method', { method: 'mock:pass' });
    // The old reference reports late: dropped.
    await h.core.report(tenant, 'mock', firstRef as string, 'not_adult');
    const waiting = await run.b.get('/t/acme/f/return');
    expect(await waiting.text()).toContain('Waiting for Test: pass');
    await run.b.get(second.headers.get('location') as string);
    const code = codeFrom(await run.b.get('/t/acme/f/return'));
    expect(await h.client.redeem(code as string, run)).toBe('confirmed');
    expect(await records()).toBe(before + 1);
  });
});
