// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Milestone 9: the eudi driver through the whole server, against the recorded
// verifier mock on loopback. Cross-device by QR and polling, same-device by
// "Open wallet" and the wallet's return, the device-dependent page, the
// configuration rules, and that nothing of the presentation or the
// sidecar's handles leaks.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { loadConfig } from '@herodes/core';
import { VerifierMock } from '@herodes/driver-eudi/verifier-mock';
import { stringify } from 'yaml';
import { driverRegistry } from '../src/drivers.js';
import { baseConfig, baseEnv, type Harness, ORIGIN, RETURN_URI, startHarness } from './harness.js';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MARKER = 'MARKER-1970-01-01';

let h: Harness;
let mock: VerifierMock;

/** A browser with a cookie jar, that never follows redirects. */
function jar(userAgent?: string) {
  const cookies = new Map<string, string>();
  const send = async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (userAgent) headers.set('user-agent', userAgent);
    if (cookies.size > 0) {
      headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    const res = await h.fetch(url.startsWith('http') ? url : `${ORIGIN}${url}`, {
      ...init,
      headers,
    });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(';');
      const eq = (pair as string).indexOf('=');
      const name = (pair as string).slice(0, eq);
      if (/Max-Age=0/.test(set)) cookies.delete(name);
      else cookies.set(name, (pair as string).slice(eq + 1));
    }
    return res;
  };
  return {
    cookies,
    get: (url: string) => send(url),
    post: (url: string, fields: Record<string, string> = {}) =>
      send(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      }),
  };
}

async function toWallet(method: string, userAgent?: string) {
  const state = `state-${crypto.randomUUID()}`;
  const { redirectUrl, requestJti } = await h.client.startFlow({
    returnUri: RETURN_URI,
    state,
    subject: `email:${crypto.randomUUID()}@example.org`,
    profile: 'eu',
  });
  const b = jar(userAgent);
  await b.get(redirectUrl);
  const methods = await b.post('/t/acme/f/continue');
  expect(await methods.text()).toContain('EU age verification app');
  const before = mock.transactions.length;
  const page = await b.post('/t/acme/f/method', { method });
  expect(page.status).toBe(200);
  const html = await page.text();
  const [cross, same] = mock.transactions.slice(before);
  return { b, html, cross: cross!, same: same!, run: { requestJti, state } };
}

async function untilDone(b: ReturnType<typeof jar>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const s = (await (await b.get('/t/acme/f/status')).json()) as { done: boolean };
    if (s.done) return;
    await Bun.sleep(20);
  }
  throw new Error('status never done');
}

function linkOf(tx: { requestUri: string }): string {
  return `openid4vp://?client_id=x&request_uri=${encodeURIComponent(tx.requestUri)}`;
}

beforeAll(async () => {
  mock = new VerifierMock().listen();
  h = await startHarness({
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config as any).tenants.acme;
      acme.drivers.eudi = { verifierUrl: mock.url, pollMs: 100 };
      acme.apps.shop.profiles.eu = {
        euCertifiedOnly: true,
        methods: ['eudi:av-app', 'eudi:wallet'],
        fallback: ['mock:paid'],
      };
    },
  });
});

afterAll(async () => {
  await h?.stop();
  mock?.stop();
});

describe('eudi through the server', () => {
  test('desktop: QR code first, "Open wallet" below; the page polls', async () => {
    const { html } = await toWallet('eudi:av-app');
    expect(html).toContain('Scan with your wallet app');
    expect(html).toContain('data-qr');
    expect(html).toContain('aria-label="QR code for your wallet app"');
    expect(html).toContain('Wallet on this device?');
    expect(html).toContain('href="openid4vp://?client_id=');
    expect(html.indexOf('data-qr')).toBeLessThan(html.indexOf('Open wallet'));
    expect(html).toContain('data-status="/t/acme/f/status"');
    expect(html).toContain('Back to Acme Shop');
    // Only the same-device transaction's link is readable; the QR code's is in its modules only.
    const cross = mock.transactions.at(-2)!;
    expect(html).not.toContain(encodeURIComponent(cross.requestUri));
    expect(html).not.toContain(cross.id);
  });

  test('phone: "Open wallet" first, the QR code behind "Show QR code"', async () => {
    const { html } = await toWallet('eudi:wallet', IPHONE);
    expect(html).toContain('Open your wallet app');
    expect(html).toContain('Wallet on another device?');
    expect(html).toContain('Show QR code');
    expect(html.indexOf('Open wallet')).toBeLessThan(html.indexOf('data-qr'));
  });

  test('cross-device: the wallet answers the QR transaction, polling ends the flow confirmed', async () => {
    const { b, cross, run } = await toWallet('eudi:av-app');
    expect(cross.template).toBeUndefined();
    expect(
      mock.present(linkOf(cross), { ageOver18: true, extra: { birth_date: MARKER } }).accepted,
    ).toBe(true);
    await untilDone(b);
    const res = await b.get('/t/acme/f');
    expect(res.status).toBe(303);
    const code = new URL(res.headers.get('location') as string).searchParams.get('code') as string;
    expect(await h.client.redeem(code, run)).toBe('confirmed');
  });

  test('cross-device: not 18 ends not_confirmed with the complaint path', async () => {
    const { b, cross } = await toWallet('eudi:wallet');
    mock.present(linkOf(cross), { ageOver18: false });
    await untilDone(b);
    const html = await (await b.get('/t/acme/f')).text();
    expect(html).toContain('We couldn&#x27;t confirm that you are 18 or older.');
  });

  test('same-device: "Open wallet" opens the wallet; it returns to this browser and the flow ends confirmed', async () => {
    const { b, html, same, run } = await toWallet('eudi:av-app', IPHONE);
    const walletLink = (html.match(/href="(openid4vp:[^"]*)"/)?.[1] ?? '').replaceAll('&amp;', '&');
    expect(mock.find(walletLink)).toBe(same);
    const { redirectUri } = mock.present(walletLink, { ageOver18: true });
    expect(redirectUri).toBe(
      `${ORIGIN}/t/acme/drivers/eudi/return?response_code=${same.responseCode}`,
    );
    const back = await b.get(redirectUri as string);
    expect(back.status).toBe(303);
    expect(back.headers.get('location')).toBe(`${h.issuer}/f/return`);
    const done = await b.get(back.headers.get('location') as string);
    expect(done.status).toBe(303);
    const code = new URL(done.headers.get('location') as string).searchParams.get('code') as string;
    expect(await h.client.redeem(code, run)).toBe('confirmed');
  });

  test('same-device: the wallet return in another browser completes nothing (S4)', async () => {
    const { b, html } = await toWallet('eudi:av-app', IPHONE);
    const walletLink = (html.match(/href="(openid4vp:[^"]*)"/)?.[1] ?? '').replaceAll('&amp;', '&');
    const { redirectUri } = mock.present(walletLink, { ageOver18: true });
    // Someone else's browser, even one in its own flow waiting on the eudi driver.
    const other = await toWallet('eudi:av-app', IPHONE);
    await jar(IPHONE).get(redirectUri as string);
    await other.b.get(redirectUri as string);
    await Bun.sleep(300);
    for (const x of [b, other.b]) {
      const s = (await (await x.get('/t/acme/f/status')).json()) as { done: boolean };
      expect(s.done).toBe(false);
    }
    // The starting browser still completes it.
    await b.get(redirectUri as string);
    await untilDone(b);
  });

  test('back from the wallet page cancels the attempt at the driver', async () => {
    const { b, cross } = await toWallet('eudi:wallet');
    const polled = () => mock.requests.filter((r) => r.includes(cross.id)).length;
    const res = await b.post('/t/acme/f/back');
    expect(res.status).toBe(303);
    await Bun.sleep(150);
    const after = polled();
    await Bun.sleep(400);
    expect(polled()).toBe(after);
  });

  test('a sidecar that is down shows the failure page with another try', async () => {
    mock.down = true;
    try {
      const { html } = await toWallet('eudi:av-app');
      expect(html).toContain('That didn&#x27;t work.');
    } finally {
      mock.down = false;
    }
  });

  test('nothing of the presentation or the sidecar handles is in output, MongoDB or Redis', async () => {
    const out = h.output();
    expect(out).not.toContain(MARKER);
    const handles = mock.transactions.flatMap((t) => [
      t.id,
      t.nonce,
      t.requestId,
      t.responseCode ?? 'n/a',
    ]);
    for (const v of handles.filter((x) => x !== 'n/a')) expect(out).not.toContain(v);
    const docs = await h.db.collection('records_acme').find({}).toArray();
    expect(JSON.stringify(docs)).not.toContain(MARKER);
    const keys = await h.rawRedis.keys(`${h.redisPrefix}*`);
    for (const k of keys) {
      const type = await h.rawRedis.type(k);
      const value = type === 'string' ? ((await h.rawRedis.get(k)) ?? '') : '';
      expect(k + value).not.toContain(MARKER);
      for (const v of handles) expect(k + value).not.toContain(v);
    }
  });
});

describe('eudi configuration', () => {
  async function load(edit: (acme: Record<string, unknown>) => void) {
    const config = await baseConfig();
    // biome-ignore lint/suspicious/noExplicitAny: test configuration
    const acme = (config as any).tenants.acme;
    acme.drivers.eudi = { verifierUrl: 'http://verifier:8080' };
    edit(acme);
    const loaded = loadConfig(
      stringify(config),
      await baseEnv(),
      driverRegistry({ HERODES_ENABLE_MOCK_DRIVER: 'true' }),
    );
    return loaded;
  }

  test('eudi methods pass euCertifiedOnly; zkpOnly refuses them (no ZKP at v0.1.0)', async () => {
    await load((acme) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      (acme as any).apps.shop.profiles.eu = {
        euCertifiedOnly: true,
        methods: ['eudi:av-app', 'eudi:wallet'],
      };
    });
    await expect(
      load((acme) => {
        // biome-ignore lint/suspicious/noExplicitAny: test configuration
        (acme as any).apps.shop.profiles.eu = { zkpOnly: true, methods: ['eudi:av-app'] };
      }),
    ).rejects.toThrow();
  });
});
