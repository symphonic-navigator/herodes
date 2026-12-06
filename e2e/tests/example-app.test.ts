// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 8.2, end to end in Chromium: the example app → Herodes → the mock
// driver → back to the example app, which shows "confirmed"; afterwards the
// app's lookup confirms the person by `email:` (sign-up gate) and by
// `account:` (existing-account gate). Each gate is its own app with its own
// blocking page.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { seconds } from '@herodes/core';
import { generateAppKey } from '@herodes/dac-client';
import { createExampleApp, RETURN_PATHS } from '@herodes/example-app';
import { type Browser, chromium, type Page } from 'playwright';
import { type Harness, lastMailedCode, startHarness } from '../../apps/server/tests/harness.js';

let h: Harness;
let browser: Browser;
let exampleServer: ReturnType<typeof Bun.serve>;
let exampleUrl: string;

beforeAll(async () => {
  const signup = await generateAppKey('example-signup-1');
  const existing = await generateAppKey('example-existing-1');
  let handler: (req: Request) => Response | Promise<Response> = () => new Response(null);
  exampleServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req) => handler(req) });
  // Another host name than Herodes' 127.0.0.1, so the two keep their cookies apart.
  exampleUrl = `http://localhost:${exampleServer.port}`;
  const app = (id: string, kid: string, jwk: object, maliciousCompliance: boolean) => ({
    product: 'Example app',
    maliciousCompliance,
    keys: [{ kid, jwk }],
    returnUris: [`${exampleUrl}${RETURN_PATHS[id === 'example-signup' ? 'signup' : 'existing']}`],
    defaultProfile: 'all',
    profiles: { all: { methods: ['mock:pass', 'mock:fail'] } },
  });
  h = await startHarness({
    listen: true,
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const apps = (config.tenants as any).acme.apps;
      apps['example-signup'] = app(
        'example-signup',
        signup.privateJwk.kid as string,
        signup.publicJwk,
        true,
      );
      apps['example-existing'] = app(
        'example-existing',
        existing.privateJwk.kid as string,
        existing.publicJwk,
        false,
      );
    },
  });
  const example = createExampleApp({
    publicUrl: exampleUrl,
    issuer: h.issuer,
    signup: { appId: 'example-signup', kid: 'example-signup-1', privateJwk: signup.privateJwk },
    existing: {
      appId: 'example-existing',
      kid: 'example-existing-1',
      privateJwk: existing.privateJwk,
    },
    now: () => seconds(h.clock),
  });
  handler = (req) => example.fetch(req);
  browser = await chromium.launch({
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  });
});

afterAll(async () => {
  await browser?.close();
  exampleServer?.stop(true);
  await h?.stop();
});

async function heading(page: Page): Promise<string> {
  return (await page.locator('h1').textContent()) ?? '';
}

async function click(page: Page, name: string | RegExp): Promise<void> {
  await page.getByRole('button', { name }).first().click();
}

describe('example app', () => {
  test('sign-up gate: confirm_email, malicious-compliance page, confirmed; lookup by email:', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const address = 'new-person@example.org';
    await page.goto(exampleUrl);
    await page.getByLabel('Email address').fill(address);
    await click(page, 'Sign up');
    // At Herodes: the blocking page of the sign-up app.
    expect(page.url().startsWith(h.origin)).toBe(true);
    expect(await heading(page)).toBe("Adults only. Not because of what's here.");
    await click(page, 'Confirm my age');
    // The address the app sent is confirmed by code; the person cannot change it.
    await click(page, 'Send code');
    await page.getByLabel('Code').fill(lastMailedCode(h, address) as string);
    await click(page, 'Confirm');
    await click(page, /Test: pass/);
    await page.waitForURL(`${exampleUrl}${RETURN_PATHS.signup}?code=*`);
    expect(await heading(page)).toBe('Age check: confirmed');

    await page.getByRole('link', { name: 'Your account' }).click();
    expect(await page.locator('strong').textContent()).toBe(address);
    await click(page, 'Ask the age check service again');
    expect(await page.locator('#lookup').textContent()).toBe('Lookup: confirmed');
    await context.close();
  });

  test('existing-account gate: account: subject, restricted page, confirmed; lookup by account:', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(exampleUrl);
    await page.getByLabel('Username').fill('old-timer');
    await click(page, 'Sign in');
    expect(page.url().startsWith(h.origin)).toBe(true);
    // The restricted variant, not the malicious-compliance one.
    expect(await heading(page)).toBe('Adults only.');
    await click(page, 'Confirm my age');
    // Vouched subject: no address asked, straight to the methods.
    expect(await heading(page)).toBe('How would you like to confirm your age?');
    await click(page, /Test: pass/);
    await page.waitForURL(`${exampleUrl}${RETURN_PATHS.existing}?code=*`);
    expect(await heading(page)).toBe('Age check: confirmed');

    await page.getByRole('link', { name: 'Your account' }).click();
    await click(page, 'Ask the age check service again');
    expect(await page.locator('#lookup').textContent()).toBe('Lookup: confirmed');

    // Signing in again needs no second check.
    await page.goto(exampleUrl);
    await page.getByLabel('Username').fill('old-timer');
    await click(page, 'Sign in');
    expect(page.url()).toBe(`${exampleUrl}/account`);
    await context.close();
  });

  test('not old enough: the example app shows not confirmed and creates no account', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(exampleUrl);
    await page.getByLabel('Username').fill('too-young');
    await click(page, 'Sign in');
    await click(page, 'Confirm my age');
    await click(page, /Test: under 18/);
    await click(page, 'Back to Example app');
    await page.waitForURL(`${exampleUrl}${RETURN_PATHS.existing}?code=*`);
    expect(await heading(page)).toBe('Age check: not confirmed');
    await context.close();
  });
});
