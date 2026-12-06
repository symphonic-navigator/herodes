// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Rate limits, spec 5.1 and DAC 8: one test per row of the table, the code
// limit across flows, client addresses and the deletion page, and no raw
// address, subject or app id in any Redis key.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DEFAULT_RATE_LIMITS } from '@herodes/core';
import { addressKey } from '../src/limits.js';
import {
  browser,
  type Harness,
  ISSUER,
  lastMailedCode,
  RETURN_URI,
  startFlow,
  startHarness,
} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    edit: (config) => {
      // The spec's table, except the per-app API rows: lowered so a test need not send 600.
      config.rateLimits = { parPerMinute: 15, tokenPerMinute: 5, lookupPerMinute: 5 };
    },
  });
});
afterAll(async () => {
  await h.stop();
});

/** Moves the fake clock to the start of the next UTC hour, so every window starts empty. */
function nextHour(): void {
  const now = h.clock.now();
  h.clock.set(Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000);
}

async function codeFlow(from: string, address: string) {
  const run = await startFlow(h, {}, h.client, undefined, from);
  await run.b.post('/t/acme/f/continue');
  const before = h.outbox.length;
  const res = await run.b.post('/t/acme/f/email', { email: address });
  return { page: await res.text(), mailed: h.outbox.length > before, run };
}

const RATE_LIMITED = 'We can&#x27;t send more codes right now.';

describe('rate limits (spec 5.1)', () => {
  test('the defaults are the table of spec 5.1', () => {
    expect(DEFAULT_RATE_LIMITS).toEqual({
      clientPerMinute: 60,
      clientApiPerMinute: 1200,
      startPer10Minutes: 10,
      parPerMinute: 600,
      tokenPerMinute: 600,
      lookupPerMinute: 600,
      codesPerAddressPerHour: 3,
      codesPerClientPerHour: 10,
      paidPerClientPerDay: 10,
      paidPerIdentifierPerDay: 3,
    });
    expect(h.core.config.rateLimits.clientPerMinute).toBe(60);
    expect(h.core.config.rateLimits.codesPerAddressPerHour).toBe(3);
  });

  test('per client address, browser pages: the 61st request in a minute gets the static page', async () => {
    nextHour();
    const b = browser(h, '203.0.113.61');
    for (let i = 0; i < 60; i++) expect((await b.get('/t/acme/f')).status).toBe(400);
    const res = await b.get('/t/acme/f');
    expect(res.status).toBe(429);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    const page = await res.text();
    expect(page).toContain('Too many requests.');
    expect(page).not.toContain('<form');
    expect(page.toLowerCase()).not.toContain('herodes');
    // Another client is not affected; the window ends after a minute.
    expect((await browser(h, '203.0.113.62').get('/t/acme/f')).status).toBe(400);
    h.clock.advance(60_000);
    expect((await b.get('/t/acme/f')).status).toBe(400);
  });

  test('per client address, start: the 11th in ten minutes gets the static page', async () => {
    nextHour();
    const from = '203.0.113.10';
    for (let i = 0; i < 10; i++) {
      const run = await startFlow(h, {}, h.client, undefined, from);
      expect(run.start.status).toBe(200);
    }
    const run = await startFlow(h, {}, h.client, undefined, from);
    expect(run.start.status).toBe(429);
    h.clock.advance(600_000);
    expect((await startFlow(h, {}, h.client, undefined, from)).start.status).toBe(200);
  });

  test('per app, par: over the limit is 429 slow_down, and another app is not affected', async () => {
    nextHour();
    const params = (i: number) => ({ returnUri: RETURN_URI, state: `state-par-limit-${i}` });
    for (let i = 0; i < 15; i++) await h.client.startFlow(params(i));
    await expect(h.client.startFlow(params(15))).rejects.toMatchObject({
      status: 429,
      error: 'slow_down',
    });
    await expect(
      h.otherClient.startFlow({
        returnUri: 'https://other.example.com/back',
        state: 'state-par-limit-other',
      }),
    ).resolves.toBeDefined();
  });

  test('per app, lookup and delete share one limit', async () => {
    nextHour();
    for (let i = 0; i < 3; i++) await h.client.lookup(`email:l${i}@example.org`);
    for (let i = 0; i < 2; i++) await h.client.delete(`email:d${i}@example.org`);
    await expect(h.client.lookup('email:l9@example.org')).rejects.toMatchObject({ status: 429 });
    await expect(h.client.delete('email:d9@example.org')).rejects.toMatchObject({ status: 429 });
    await expect(h.otherClient.lookup('email:l9@example.org')).resolves.toBe('not_confirmed');
  });

  test('per client address, API: a client over 1200 a minute gets 429 before any app check', async () => {
    nextHour();
    const post = () =>
      h.fetch(`${ISSUER}/dac/v1/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': '198.51.100.7',
        },
        body: 'assertion=x',
      });
    const metadata = (from: string) =>
      h.fetch(`${h.origin}/.well-known/dac/t/acme`, { headers: { 'x-forwarded-for': from } });
    for (let i = 0; i < 1199; i++) await metadata('198.51.100.7');
    expect((await post()).status).toBe(400);
    const res = await post();
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'slow_down' });
    expect((await metadata('198.51.100.7')).status).toBe(429);
    expect((await metadata('198.51.100.8')).status).toBe(200);
  }, 60_000);

  test('codes per address: 3 an hour across flows from different client addresses', async () => {
    nextHour();
    const address = 'capped@example.org';
    for (let i = 0; i < 3; i++) {
      const r = await codeFlow(`192.0.2.${i + 1}`, address);
      expect(r.mailed).toBe(true);
      expect(r.page).not.toContain(RATE_LIMITED);
    }
    const fourth = await codeFlow('192.0.2.99', address);
    expect(fourth.mailed).toBe(false);
    expect(fourth.page).toContain(RATE_LIMITED);
    // The deletion page shares the limit.
    const d = browser(h, '192.0.2.100');
    const before = h.outbox.length;
    const del = await d.post('/t/acme/delete/email', { email: address });
    expect(await del.text()).toContain(RATE_LIMITED);
    expect(h.outbox.length).toBe(before);
    // Another address is not affected, and the next hour opens the window again.
    expect((await codeFlow('192.0.2.99', 'other@example.org')).mailed).toBe(true);
    nextHour();
    expect((await codeFlow('192.0.2.99', address)).mailed).toBe(true);
  });

  test('codes per client address: 10 an hour, whatever the addresses', async () => {
    nextHour();
    const from = '192.0.2.200';
    // Start is limited to 10 per 10 minutes, so each flow starts from its own address.
    for (let i = 0; i < 10; i++) {
      const run = await startFlow(h, {}, h.client, undefined, `198.18.0.${i}`);
      await run.b.post('/t/acme/f/continue');
      const b = browserWithCookie(run.b.cookie(), from);
      await b.post('/t/acme/f/email', { email: `many${i}@example.org` });
      expect(lastMailedCode(h, `many${i}@example.org`)).not.toBeNull();
    }
    const run = await startFlow(h, {}, h.client, undefined, '198.18.0.99');
    await run.b.post('/t/acme/f/continue');
    const b = browserWithCookie(run.b.cookie(), from);
    const res = await b.post('/t/acme/f/email', { email: 'many99@example.org' });
    expect(await res.text()).toContain(RATE_LIMITED);
    expect(lastMailedCode(h, 'many99@example.org')).toBeNull();
  });

  test('per app, token: over the limit is 429 slow_down', async () => {
    nextHour();
    const fake = (i: number) => `${'A'.repeat(42)}${i}`;
    const expectRun = { requestJti: 'jti-that-does-not-exist', state: 'state-for-token-limit' };
    for (let i = 0; i < 5; i++) {
      await expect(h.client.redeem(fake(i), expectRun)).rejects.toMatchObject({
        status: 400,
        error: 'invalid_request',
      });
    }
    await expect(h.client.redeem(fake(5), expectRun)).rejects.toMatchObject({
      status: 429,
      error: 'slow_down',
    });
  });

  test('the waiting page poll counts against the API limit, not the browser one', async () => {
    nextHour();
    const b = browser(h, '203.0.113.90');
    for (let i = 0; i < 100; i++) expect((await b.get('/t/acme/f/status')).status).toBe(200);
    expect((await b.get('/t/acme/f')).status).toBe(400);
  });

  test('IPv6 clients are counted by their /64', async () => {
    nextHour();
    for (let i = 0; i < 60; i++) {
      expect((await browser(h, `2001:db8:7:7::${i.toString(16)}`).get('/t/acme/f')).status).toBe(
        400,
      );
    }
    expect((await browser(h, '2001:db8:7:7:ffff::1').get('/t/acme/f')).status).toBe(429);
    expect((await browser(h, '2001:db8:7:8::1').get('/t/acme/f')).status).toBe(400);
  });

  test('address keys: IPv4 as is, IPv4-mapped as IPv4, IPv6 by /64', () => {
    expect(addressKey('203.0.113.5')).toBe('203.0.113.5');
    expect(addressKey('::ffff:203.0.113.5')).toBe('203.0.113.5');
    expect(addressKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:0DB8:0001:0002:ffff::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('[2001:db8:1:2::1]')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('unknown')).toBe('unknown');
  });

  test("a code refused by the limit does not use up one of the flow's three codes", async () => {
    nextHour();
    h.clock.advance(55 * 60_000); // near the end of the hour, so the next one comes within the flow's life
    const address = 'refused-twice@example.org';
    for (let i = 0; i < 3; i++)
      expect((await codeFlow(`192.0.2.${i + 50}`, address)).mailed).toBe(true);
    const r = await codeFlow('192.0.2.60', address);
    expect(r.page).toContain(RATE_LIMITED);
    for (let i = 0; i < 3; i++) await r.run.b.post('/t/acme/f/email', { email: address });
    h.clock.advance(6 * 60_000);
    const res = await r.run.b.post('/t/acme/f/email', { email: 'another-one@example.org' });
    expect(await res.text()).toContain('Check your inbox');
  });

  test('no Redis key holds a client address, an email address or an app id in clear', async () => {
    const keys = await h.rawRedis.keys(`${h.redisPrefix}*`);
    const limiterKeys = keys.filter((k) => k.includes(':rl:'));
    expect(limiterKeys.length).toBeGreaterThan(0);
    for (const k of keys) {
      for (const needle of [
        '203.0.113',
        '198.51.100',
        '192.0.2',
        '2001:db8',
        'example.org',
        ':shop:',
      ]) {
        expect(k).not.toContain(needle);
      }
    }
    for (const k of limiterKeys) {
      expect(k).toMatch(/^.*h:acme:rl:[a-z_]+:[A-Za-z0-9_-]{22}:[0-9]+$/);
    }
  });
});

function browserWithCookie(cookie: string, from: string) {
  const b = browser(h, from);
  b.setCookie(cookie);
  return b;
}
