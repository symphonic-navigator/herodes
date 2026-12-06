// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 8.1 in a real browser: the DAC conformance service suite against
// Herodes over HTTP, every flow driven through the hosted pages in Chromium
// with the mock driver.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { seconds } from '@herodes/core';
import { type ExitKind, formatReport, runServiceSuite } from '@herodes/dac-conformance';
import { type Browser, chromium } from 'playwright';
import {
  type Harness,
  RETURN_URI,
  startHarness,
  testKeys,
  VECTOR_NOW,
  vectorKeys,
} from '../../apps/server/tests/harness.js';

let h: Harness;
let browser: Browser;

beforeAll(async () => {
  h = await startHarness({
    listen: true,
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config.tenants as any).acme;
      acme.drivers.mock.costCap = { perDay: 0, perMonth: 0 };
      acme.apps.shop.profiles['paid-only'] = { methods: ['mock:paid'] };
      acme.apps.shop.profiles['with-broken'] = { methods: ['mock:pass', 'mock:broken'] };
    },
  });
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

const METHOD: Partial<Record<ExitKind, RegExp>> = {
  confirmed: /Test: pass/,
  not_old_enough: /Test: under 18/,
  technical_failure: /Test: error/,
  outage: /Test: broken/,
};

/** Clicks through the hosted pages and returns the URL the browser was sent back to. */
async function drive(startUrl: string, end: ExitKind): Promise<string> {
  const context = await browser.newContext();
  const page = await context.newPage();
  let back: string | null = null;
  // The app is not reachable: the request to it is what counts.
  context.on('request', (req) => {
    if (req.url().startsWith(`${RETURN_URI}?`)) back = req.url();
  });
  const click = (name: string | RegExp) => page.getByRole('button', { name }).first().click();
  try {
    await page.goto(startUrl);
    if (end === 'timeout') h.clock.advance(16 * 60_000);
    if (end !== 'abort') await click('Confirm my age');
    if (end === 'timeout') h.clock.set(VECTOR_NOW * 1000);
    const method = METHOD[end];
    if (method) await click(method);
    if (end !== 'confirmed') await click(/^Back to /);
    const until = Date.now() + 10_000;
    while (!back && Date.now() < until) await Bun.sleep(25);
    if (!back) throw new Error('no return');
    return back;
  } finally {
    await context.close();
  }
}

test('Herodes passes the service suite in Chromium', async () => {
  const k = await testKeys();
  const report = await runServiceSuite({
    metadataUrl: `${h.origin}/.well-known/dac/t/acme`,
    app: {
      appId: 'shop',
      privateJwk: vectorKeys.app.private_jwk,
      kid: vectorKeys.app.kid,
      returnUri: RETURN_URI,
    },
    otherApp: { appId: 'other', privateJwk: k.other.privateJwk, kid: 'other-1' },
    driveBrowser: drive,
    requestFor: (end) =>
      end === 'no_method'
        ? { profile: 'paid-only' }
        : end === 'outage'
          ? { profile: 'with-broken' }
          : undefined,
    now: () => seconds(h.clock),
    lookupRuns: 5,
  });
  if (!report.passed) console.log(formatReport(report));
  expect(report.checks.filter((c) => c.status !== 'pass')).toEqual([]);
}, 120_000);
