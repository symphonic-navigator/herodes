// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 6.3, end to end in Chromium against the real server with the mock
// driver: every exit of spec 3.2 ends in a 303 to `return_uri?code=` and an
// answer of the same length; `not_confirmed` leaves only after a click; no
// navigated URL or Referer carries the address, the state, a code before the
// return, or an answer (M3); stale links never redirect (Review Focus 2); the
// waiting page works with and without JavaScript.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import {
  type Harness,
  lastMailedCode,
  RETURN_URI,
  startHarness,
  VECTOR_NOW,
} from '../../apps/server/tests/harness.js';

let h: Harness;
let browser: Browser;

/** Every URL the browser asked for, and every Referer it sent. */
interface Trail {
  urls: string[];
  referers: string[];
  /** Returns to the app already redeemed. */
  seen: number;
}

async function newContext(opts: { javaScriptEnabled?: boolean } = {}) {
  const context = await browser.newContext(opts);
  const trail: Trail = { urls: [], referers: [], seen: 0 };
  context.on('request', (req) => {
    trail.urls.push(req.url());
    const ref = req.headers().referer;
    if (ref) trail.referers.push(ref);
  });
  return { context, trail };
}

/** State values all have the same length, so answers do too (spec 3.2). */
function newState(): string {
  return `state-${crypto.randomUUID()}`;
}

async function begin(
  context: BrowserContext,
  params: { subject?: string; confirmEmail?: string; profile?: string } = {},
): Promise<{ page: Page; state: string; requestJti: string; redirectUrl: string }> {
  const state = newState();
  const { redirectUrl, requestJti } = await h.client.startFlow({
    returnUri: RETURN_URI,
    state,
    ...params,
  });
  const page = await context.newPage();
  await page.goto(redirectUrl);
  return { page, state, requestJti, redirectUrl };
}

/**
 * Waits for the browser to go to the app's return URI and redeems the code
 * there. The app itself is not reachable (every host but loopback fails to
 * resolve), so the request is what counts, not the page it would load.
 */
async function returned(
  trail: Trail,
  run: { state: string; requestJti: string },
  timeout = 15_000,
): Promise<'confirmed' | 'not_confirmed'> {
  const until = Date.now() + timeout;
  for (;;) {
    const returns = trail.urls.filter((u) => u.startsWith(`${RETURN_URI}?code=`));
    if (returns.length > trail.seen) {
      trail.seen = returns.length;
      const code = new URL(returns.at(-1) as string).searchParams.get('code') as string;
      return h.client.redeem(code, run);
    }
    if (Date.now() > until) throw new Error('no return to the app');
    await Bun.sleep(50);
  }
}

async function click(page: Page, name: string | RegExp): Promise<void> {
  await page.getByRole('button', { name }).first().click();
}

async function heading(page: Page): Promise<string> {
  return (await page.locator('h1').textContent()) ?? '';
}

beforeAll(async () => {
  h = await startHarness({
    listen: true,
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config as any).tenants.acme;
      acme.paidBlockDays = 7;
      // The mock's hand-over leaves the service's origin, as a real provider's does.
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      acme.drivers.mock.handoverOrigin = String((config as any).publicUrl).replace(
        '127.0.0.1',
        'localhost',
      );
      acme.apps.shop.profiles['with-broken'] = { methods: ['mock:pass', 'mock:broken'] };
      acme.apps.shop.profiles['paid-only'] = { methods: ['mock:paid'] };
    },
  });
  // Only loopback resolves: the app's return URI and the operator's links fail at once.
  browser = await chromium.launch({
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  });
});

afterAll(async () => {
  await browser?.close();
  await h?.stop();
});

beforeEach(() => {
  h.clock.set(VECTOR_NOW * 1000);
});

describe('exits (spec 3.2, M1)', () => {
  test('confirmed through email confirmation; nothing readable in any URL (M3)', async () => {
    const { context, trail } = await newContext();
    const address = 'browser-person@example.org';
    const run = await begin(context);
    expect(await heading(run.page)).toBe("Adults only. Not because of what's here.");
    await click(run.page, 'Confirm my age');
    await run.page.getByLabel('Email address').fill(address);
    await click(run.page, 'Send code');
    expect(await heading(run.page)).toBe('Check your inbox');
    const mailed = lastMailedCode(h, address) as string;
    await run.page.getByLabel('Code').fill(mailed);
    await click(run.page, 'Confirm');
    expect(await heading(run.page)).toBe('How would you like to confirm your age?');
    // A single click leads to the return: confirmed redirects at once.
    await click(run.page, /Test: pass/);
    expect(await returned(trail, run)).toBe('confirmed');
    const answer = h.answers.at(-1) as string;

    const returnUrl = trail.urls.find((u) => u.startsWith(`${RETURN_URI}?code=`)) as string;
    const code = new URL(returnUrl).searchParams.get('code') as string;
    const secrets = [address, 'browser-person', run.state, mailed, answer];
    for (const u of [...trail.urls, ...trail.referers]) {
      for (const s of secrets) expect(u).not.toContain(s);
      // The code appears only in the final return.
      if (u.includes(code)) expect(u).toBe(returnUrl);
    }
    // No Referer ever leaves the hosted pages (Referrer-Policy: no-referrer), as the
    // server saw it. Playwright's view of a failed request's headers can be provisional.
    expect(h.referers.filter((r) => r.startsWith(h.origin))).toEqual([]);
    await context.close();
  });

  test('not old enough: the page stays until the person clicks back; free methods stay open', async () => {
    const { context, trail } = await newContext();
    const subject = 'email:too-young-browser@example.org';
    const run = await begin(context, { subject });
    await click(run.page, 'Confirm my age');
    await click(run.page, /Test: under 18/);
    expect(await heading(run.page)).toBe("We couldn't confirm that you are 18 or older.");
    expect(await run.page.getByText('If you think this is wrong, contact Acme Ltd:').count()).toBe(
      1,
    );
    await run.page.waitForTimeout(500);
    expect(trail.urls.some((u) => u.startsWith(RETURN_URI))).toBe(false);
    await click(run.page, 'Back to Acme Shop');
    expect(await returned(trail, run)).toBe('not_confirmed');

    // Free methods are never blocked (spec 5.3): the next flow offers the choice again,
    // without the paid methods (paidBlockDays 7 in this suite).
    const again = await begin(context, { subject });
    await click(again.page, 'Confirm my age');
    expect(await heading(again.page)).toBe('How would you like to confirm your age?');
    expect(await again.page.getByText(/Test: paid/).count()).toBe(0);
    await click(again.page, /Test: pass/);
    expect(await returned(trail, again)).toBe('confirmed');
    await context.close();
  });

  test('back from the blocking page', async () => {
    const { context, trail } = await newContext();
    const run = await begin(context, { subject: 'email:back-browser@example.org' });
    await click(run.page, 'Back to Acme Shop');
    expect(await returned(trail, run)).toBe('not_confirmed');
    await context.close();
  });

  test('technical failure at the proof source, then back', async () => {
    const { context, trail } = await newContext();
    const run = await begin(context, { subject: 'email:error-browser@example.org' });
    await click(run.page, 'Confirm my age');
    await click(run.page, /Test: error/);
    expect(await heading(run.page)).toBe("That didn't work.");
    await click(run.page, 'Back to Acme Shop');
    expect(await returned(trail, run)).toBe('not_confirmed');
    await context.close();
  });

  test('the driver throws: failure page, another method works', async () => {
    const { context, trail } = await newContext();
    const run = await begin(context, {
      subject: 'email:broken-browser@example.org',
      profile: 'with-broken',
    });
    await click(run.page, 'Confirm my age');
    await click(run.page, /Test: broken/);
    expect(await heading(run.page)).toBe("That didn't work.");
    await click(run.page, 'Choose another method');
    await click(run.page, /Test: pass/);
    expect(await returned(trail, run)).toBe('confirmed');
    await context.close();
  });

  test('flow timeout: the page still sends the person back', async () => {
    const { context, trail } = await newContext();
    const run = await begin(context, { subject: 'email:slow-browser@example.org' });
    h.clock.advance(16 * 60_000);
    await click(run.page, 'Confirm my age');
    expect(await heading(run.page)).toBe('This took too long.');
    await click(run.page, 'Back to Acme Shop');
    expect(await returned(trail, run)).toBe('not_confirmed');
    await context.close();
  });

  test('no method left (paid methods blocked, no free one): try tomorrow (S8)', async () => {
    const { context, trail } = await newContext();
    const subject = 'email:paid-blocked-browser@example.org';
    const first = await begin(context, { subject });
    await click(first.page, 'Confirm my age');
    await click(first.page, /Test: under 18/);
    await click(first.page, 'Back to Acme Shop');
    expect(await returned(trail, first)).toBe('not_confirmed');
    // Free methods are never blocked; paid ones stay blocked for 7 days (paidBlockDays).
    h.clock.advance(25 * 3_600_000);
    const run = await begin(context, { subject, profile: 'paid-only' });
    await click(run.page, 'Confirm my age');
    expect(await heading(run.page)).toBe("We can't check your age right now.");
    await click(run.page, 'Back to Acme Shop');
    expect(await returned(trail, run)).toBe('not_confirmed');
    await context.close();
  });

  test('every answer so far has the same length', () => {
    expect(h.answers.length).toBeGreaterThan(8);
    expect(new Set(h.answers.map((a) => a.length)).size).toBe(1);
  });
});

describe('methods page', () => {
  test('a single method is still a choice; fallback methods under their heading', async () => {
    const { context } = await newContext();
    const single = await begin(context, { subject: 'email:eu-browser@example.org', profile: 'eu' });
    await click(single.page, 'Confirm my age');
    expect(await heading(single.page)).toBe('How would you like to confirm your age?');
    expect(await single.page.locator('button[type=submit]').count()).toBe(2); // method + back
    expect(await single.page.getByText('Other ways to confirm your age').count()).toBe(0);

    const both = await begin(context, { subject: 'email:all-browser@example.org' });
    await click(both.page, 'Confirm my age');
    const other = both.page.getByRole('heading', { name: 'Other ways to confirm your age' });
    expect(await other.count()).toBe(1);
    const html = await both.page.content();
    expect(html.indexOf('Other ways to confirm your age')).toBeLessThan(html.indexOf('Test: paid'));
    await context.close();
  });
});

describe('waiting page', () => {
  test('with JavaScript: the status poll moves on once the outcome arrives', async () => {
    const { context, trail } = await newContext();
    const run = await begin(context, { subject: 'email:wait-js@example.org' });
    await click(run.page, 'Confirm my age');
    await click(run.page, /Test: slow/);
    expect(await heading(run.page)).toBe('Waiting for Test: slow…');
    expect(await returned(trail, run, 4_500)).toBe('confirmed');
    await context.close();
  });

  test('without JavaScript: the meta refresh moves on', async () => {
    const { context, trail } = await newContext({ javaScriptEnabled: false });
    const run = await begin(context, { subject: 'email:wait-nojs@example.org' });
    await click(run.page, 'Confirm my age');
    await click(run.page, /Test: slow/);
    expect(await heading(run.page)).toBe('Waiting for Test: slow…');
    expect(await returned(trail, run, 12_000)).toBe('confirmed');
    await context.close();
  });
});

describe('stale links (Review Focus 2)', () => {
  test('reload, back button and a second tab after the end never redirect', async () => {
    const { context, trail } = await newContext();
    const run = await begin(context, { subject: 'email:tabs-browser@example.org' });
    const second = await context.newPage();
    // The same start link in a second tab: used, so expired; the first tab's flow lives on.
    await second.goto(run.redirectUrl);
    expect(await heading(second)).toBe('This link has expired.');
    await click(run.page, 'Confirm my age');
    // The flow page in the second tab is the same flow.
    await second.goto(`${h.origin}/t/acme/f`);
    expect(await heading(second)).toBe('How would you like to confirm your age?');
    await click(run.page, /Test: pass/);
    expect(await returned(trail, run)).toBe('confirmed');
    const codes = trail.urls.filter((u) => u.startsWith(`${RETURN_URI}?code=`)).length;

    // Reloading the flow page or the provider's way back after the end.
    const third = await context.newPage();
    await third.goto(`${h.origin}/t/acme/f`);
    expect(await heading(third)).toBe('This link has expired.');
    await third.goto(`${h.origin}/t/acme/f/return`);
    expect(await heading(third)).toBe('This link has expired.');
    await second.reload();
    expect(await heading(second)).toBe('This link has expired.');
    await click(second, 'Back to Acme Shop').catch(() => {});
    await second.goto(run.redirectUrl);
    expect(await heading(second)).toBe('This link has expired.');
    expect(trail.urls.filter((u) => u.startsWith(`${RETURN_URI}?code=`)).length).toBe(codes);
    await context.close();
  });
});
