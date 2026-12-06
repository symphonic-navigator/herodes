// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Cost cap and paid blocks, spec 5.3 to 5.5: paid sessions counted when they
// are created, day and month windows in UTC, counts that survive a restart,
// paid methods hidden for everyone at the cap, the paid block of one subject,
// and the "try again tomorrow" page when nothing is left (S8).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { CostCap, costWindows } from '@herodes/core';
import { codeFrom, type Harness, startFlow, startHarness, vouchedFlow } from './harness.js';

const PAID = 'value="mock:paid"';
const DAY_MS = 86_400_000;

/** Seconds of a UTC date. */
const at = (iso: string) => Date.parse(iso);

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config.tenants as any).acme;
      acme.paidBlockDays = 7;
      acme.apps.shop.profiles['paid-only'] = { methods: ['mock:paid'] };
    },
  });
});
afterAll(async () => {
  await h.stop();
});

async function methodsPage(subject: string, profile?: string): Promise<string> {
  const run = await startFlow(h, { subject, ...(profile ? { profile } : {}) });
  const res = await run.b.post('/t/acme/f/continue');
  return res.text();
}

async function fill(n: number): Promise<void> {
  const tenant = h.core.tenant('acme');
  if (!tenant) throw new Error('no tenant');
  const now = Math.floor(h.clock.now() / 1000);
  for (let i = 0; i < n; i++) expect(await h.core.costs.tryReserve(tenant, 'mock', now)).toBe(true);
}

async function statCount(event: string): Promise<number> {
  const rows = await h.core.stats.read('acme', 1, Math.floor(h.clock.now() / 1000));
  return rows.reduce((sum, r) => sum + ((r.counts as Record<string, number>)[event] ?? 0), 0);
}

describe('cost cap (spec 5.4)', () => {
  test('the 20th paid session is allowed, the 21st is hidden for everyone', async () => {
    h.clock.set(at('2026-12-07T10:00:00Z'));
    await fill(19);
    expect(await methodsPage('email:cap-a@example.org')).toContain(PAID);
    const cappedBefore = await statCount('cap_reached');
    expect((await vouchedFlow(h, 'email:cap-a@example.org', 'mock:paid')).result).toBe('confirmed');
    // Cap reached: paid methods are gone for every subject; free ones stay.
    const page = await methodsPage('email:cap-b@example.org');
    expect(page).not.toContain(PAID);
    expect(page).toContain('value="mock:pass"');
    expect(await statCount('cap_reached')).toBe(cappedBefore + 1);
  });

  test('a person who picked a paid method before the cap was taken gets the method choice again', async () => {
    h.clock.set(at('2026-12-08T10:00:00Z'));
    await fill(19);
    const run = await startFlow(h, { subject: 'email:race@example.org' });
    expect(await (await run.b.post('/t/acme/f/continue')).text()).toContain(PAID);
    await fill(1); // someone else takes the 20th
    const res = await run.b.post('/t/acme/f/method', { method: 'mock:paid' });
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).not.toContain(PAID);
    expect(page).toContain('value="mock:pass"');
  });

  test('cap window rollover: midnight UTC opens the day again; a flow past the choice finishes', async () => {
    h.clock.set(at('2026-12-09T23:59:00Z'));
    await fill(19);
    // This flow takes the 20th session just before midnight and finishes after it.
    const run = await startFlow(h, { subject: 'email:midnight@example.org' });
    await run.b.post('/t/acme/f/continue');
    const handover = await run.b.post('/t/acme/f/method', { method: 'mock:paid' });
    expect(handover.status).toBe(303);
    expect(await methodsPage('email:before-midnight@example.org')).not.toContain(PAID);
    h.clock.set(at('2026-12-10T00:00:00Z'));
    expect(await methodsPage('email:after-midnight@example.org')).toContain(PAID);
    let res = await run.b.get(handover.headers.get('location') as string);
    res = await run.b.get(res.headers.get('location') as string);
    const code = codeFrom(res);
    expect(code).not.toBeNull();
    expect(await h.client.redeem(code as string, run)).toBe('confirmed');
  });

  test('the month cap holds across days, and a new month opens it', async () => {
    // 300 a month: spread over days so no day reaches 20.
    h.clock.set(at('2027-01-01T12:00:00Z'));
    for (let d = 0; d < 15; d++) {
      await fill(d === 14 ? 19 : 20);
      h.clock.advance(DAY_MS);
    }
    // 2027-01-16: day count 0, month count 299.
    expect(await methodsPage('email:month-a@example.org')).toContain(PAID);
    await fill(1);
    expect(await methodsPage('email:month-b@example.org')).not.toContain(PAID);
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    const now = Math.floor(h.clock.now() / 1000);
    expect(await h.core.costs.tryReserve(tenant, 'mock', now)).toBe(false);
    h.clock.set(at('2027-02-01T00:00:00Z'));
    expect(await methodsPage('email:month-c@example.org')).toContain(PAID);
  });

  test('a refused month reservation does not use up the day', async () => {
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    // Fill June 2027 to 300 over 15 days, then try on the 30th.
    for (let d = 1; d <= 15; d++) {
      h.clock.set(at(`2027-06-${String(d).padStart(2, '0')}T12:00:00Z`));
      await fill(20);
    }
    h.clock.set(at('2027-06-30T12:00:00Z'));
    const now = Math.floor(h.clock.now() / 1000);
    expect(await h.core.costs.tryReserve(tenant, 'mock', now)).toBe(false);
    expect(await h.core.costs.tryReserve(tenant, 'mock', now)).toBe(false);
    const day = await h.db
      .collection('costs')
      .findOne({ _id: `acme:mock:d:2027-06-30` as unknown as never });
    expect(day?.n ?? 0).toBe(0);
  });

  test('counts live in MongoDB: a restarted server sees the same cap', async () => {
    h.clock.set(at('2027-01-20T12:00:00Z'));
    const tenant = h.core.tenant('acme');
    if (!tenant) throw new Error('no tenant');
    const now = Math.floor(h.clock.now() / 1000);
    const fresh = new CostCap(h.db);
    await fresh.init();
    expect(await fresh.reached(tenant, 'mock', now)).toBe(true);
    // The documents hold counts only.
    for (const doc of await h.db.collection('costs').find({}).toArray()) {
      expect(Object.keys(doc).sort()).toEqual(['_id', 'n', 'x']);
      expect(String(doc._id)).toMatch(/^acme:mock:(d:\d{4}-\d{2}-\d{2}|m:\d{4}-\d{2})$/);
    }
  });

  test('UTC windows', () => {
    const w = costWindows(at('2026-12-31T23:59:59Z') / 1000);
    expect(w.day).toBe('2026-12-31');
    expect(w.month).toBe('2026-12');
    expect(w.dayEnds.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(w.monthEnds.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  test('no method left: "try again tomorrow", a no_method statistic, and not_confirmed', async () => {
    h.clock.set(at('2027-03-01T10:00:00Z'));
    await fill(20);
    const before = await statCount('no_method');
    const run = await startFlow(h, { subject: 'email:nothing@example.org', profile: 'paid-only' });
    const page = await (await run.b.post('/t/acme/f/continue')).text();
    expect(page).toContain('We can&#x27;t check your age right now.');
    expect(await statCount('no_method')).toBe(before + 1);
    // A reload does not count again, nor does a double submit of another flow.
    await run.b.get('/t/acme/f');
    expect(await statCount('no_method')).toBe(before + 1);
    const twice = await startFlow(h, {
      subject: 'email:nothing2@example.org',
      profile: 'paid-only',
    });
    await Promise.all([twice.b.post('/t/acme/f/continue'), twice.b.post('/t/acme/f/continue')]);
    await twice.b.get('/t/acme/f');
    expect(await statCount('no_method')).toBe(before + 2);
    const code = codeFrom(await run.b.post('/t/acme/f/back'));
    expect(await h.client.redeem(code as string, run)).toBe('not_confirmed');
  });
});

describe('paid blocks (spec 5.3)', () => {
  test('paidBlockDays 7: free methods return after 24 h, paid ones after 7 days', async () => {
    h.clock.set(at('2027-04-01T10:00:00Z'));
    const subject = 'email:young@example.org';
    expect((await vouchedFlow(h, subject, 'mock:fail')).result).toBe('not_confirmed');
    // Within 24 hours: blocked.
    h.clock.advance(DAY_MS - 60_000);
    expect(await methodsPage(subject)).toContain('You can try again in 24 hours.');
    // After 24 hours: free methods only.
    h.clock.advance(120_000);
    const page = await methodsPage(subject);
    expect(page).toContain('value="mock:pass"');
    expect(page).not.toContain(PAID);
    // Someone else still sees paid methods: the block is on the subject, not everyone.
    expect(await methodsPage('email:grown-up@example.org')).toContain(PAID);
    // After 7 days: paid methods again.
    h.clock.set(at('2027-04-08T10:00:01Z'));
    expect(await methodsPage(subject)).toContain(PAID);
  });

  test('a paid-only profile shows "try again tomorrow" to a paid-blocked subject', async () => {
    h.clock.set(at('2027-05-01T10:00:00Z'));
    const subject = 'email:young2@example.org';
    expect((await vouchedFlow(h, subject, 'mock:fail')).result).toBe('not_confirmed');
    h.clock.advance(2 * DAY_MS);
    expect(await methodsPage(subject, 'paid-only')).toContain(
      'We can&#x27;t check your age right now.',
    );
  });
});
