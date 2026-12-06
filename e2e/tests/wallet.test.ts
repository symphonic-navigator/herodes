// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 9.2, end to end in Chromium against the real server with the eudi
// driver and the recorded verifier mock on loopback: desktop shows the QR
// code first and moves on by itself when the wallet answers it; a phone shows
// "Open wallet" first, and the wallet's return to the same browser ends the
// flow; the CSP allows the inline SVG QR code without any exception.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { VerifierMock } from '@herodes/driver-eudi/verifier-mock';
import { type Browser, type BrowserContext, chromium, devices } from 'playwright';
import { type Harness, RETURN_URI, startHarness } from '../../apps/server/tests/harness.js';

let h: Harness;
let mock: VerifierMock;
let browser: Browser;

async function context(opts: Parameters<Browser['newContext']>[0] = {}) {
  const ctx = await browser.newContext(opts);
  const urls: string[] = [];
  const violations: string[] = [];
  ctx.on('request', (r) => urls.push(r.url()));
  ctx.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
  });
  return { ctx, urls, violations };
}

async function toWallet(ctx: BrowserContext, method: RegExp) {
  const state = `state-${crypto.randomUUID()}`;
  const { redirectUrl, requestJti } = await h.client.startFlow({
    returnUri: RETURN_URI,
    state,
    subject: `email:${crypto.randomUUID()}@example.org`,
    profile: 'eu',
  });
  const page = await ctx.newPage();
  page.on('console', () => {});
  await page.goto(redirectUrl);
  await page.getByRole('button', { name: 'Confirm my age' }).click();
  const before = mock.transactions.length;
  await page.getByRole('button', { name: method }).click();
  const [cross, same] = mock.transactions.slice(before);
  return { page, run: { requestJti, state }, cross: cross!, same: same! };
}

async function returned(urls: string[], run: { requestJti: string; state: string }) {
  const until = Date.now() + 15_000;
  for (;;) {
    const back = urls.find((u) => u.startsWith(`${RETURN_URI}?code=`));
    if (back) return h.client.redeem(new URL(back).searchParams.get('code') as string, run);
    if (Date.now() > until) throw new Error('no return to the app');
    await Bun.sleep(50);
  }
}

beforeAll(async () => {
  mock = new VerifierMock().listen();
  h = await startHarness({
    listen: true,
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config as any).tenants.acme;
      acme.drivers.eudi = { verifierUrl: mock.url, pollMs: 200 };
      acme.apps.shop.profiles.eu = {
        euCertifiedOnly: true,
        methods: ['eudi:av-app', 'eudi:wallet'],
      };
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
  mock?.stop();
});

describe('wallet page (spec 6.4)', () => {
  test('desktop: QR code first; the page moves on by itself when the wallet answers', async () => {
    const { ctx, urls, violations } = await context();
    const { page, run, cross } = await toWallet(ctx, /EU age verification app/);
    expect(await page.locator('h1').textContent()).toBe('Scan with your wallet app');
    const qr = page.getByRole('img', { name: 'QR code for your wallet app' });
    expect(await qr.isVisible()).toBe(true);
    const box = await qr.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(150);
    expect(await page.getByRole('link', { name: 'Open wallet' }).isVisible()).toBe(true);
    mock.present(`x://?request_uri=${encodeURIComponent(cross.requestUri)}`, { ageOver18: true });
    expect(await returned(urls, run)).toBe('confirmed');
    expect(violations).toEqual([]);
    await ctx.close();
  });

  test('phone: "Open wallet" first; the wallet returns to this browser and the flow ends confirmed', async () => {
    const { ctx, urls } = await context({ ...devices['iPhone 13'] });
    const { page, run } = await toWallet(ctx, /EU Digital Identity Wallet/);
    expect(await page.locator('h1').textContent()).toBe('Open your wallet app');
    const qr = page.getByRole('img', { name: 'QR code for your wallet app' });
    expect(await qr.isVisible()).toBe(false);
    await page.getByText('Show QR code').click();
    expect(await qr.isVisible()).toBe(true);
    // A real phone would open the wallet app here; the test follows "Open wallet" by hand.
    const href = (await page
      .getByRole('link', { name: 'Open wallet' })
      .getAttribute('href')) as string;
    const opened = await ctx.request.get(href, { maxRedirects: 0 });
    expect(opened.status()).toBe(303);
    const walletLink = opened.headers().location as string;
    expect(walletLink.startsWith('openid4vp://')).toBe(true);
    const { redirectUri } = mock.present(walletLink, { ageOver18: true });
    await page.goto(redirectUri as string).catch(() => {});
    expect(await returned(urls, run)).toBe('confirmed');
    await ctx.close();
  });
});
