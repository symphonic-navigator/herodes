// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Milestone 10: the yoti and didit drivers through the whole server, against
// the provider mocks on loopback (documented shapes, not recorded). The
// hand-over, the signed webhook that only triggers the authenticated read,
// the browser's return, the cost cap reserved before the provider session
// is created, and that no evidence a provider returns (marker values in the
// fixtures) and no provider handle reaches output, MongoDB or Redis.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  AGE_ESTIMATION_WORKFLOW,
  MOCK_API_KEY as DIDIT_KEY,
  DiditMock,
  ID_DOCUMENT_WORKFLOW,
  MOCK_WEBHOOK_SECRET,
} from '@herodes/driver-didit/provider-mock';
import {
  MOCK_SDK_ID,
  MOCK_API_KEY as YOTI_KEY,
  YotiMock,
} from '@herodes/driver-yoti/provider-mock';
import {
  type Browser,
  codeFrom,
  type Harness,
  ORIGIN,
  startFlow,
  startHarness,
} from './harness.js';

const MARKERS = ['MARKER-1970-01-01', 'MARKER-NAME-Ada', 'MARKER-EVIDENCE-7c1f', 'marker-front'];

let h: Harness;
let yoti: YotiMock;
let didit: DiditMock;

beforeAll(async () => {
  yoti = (await new YotiMock().init()).listen();
  didit = new DiditMock().listen();
  h = await startHarness({
    edit: (config, env) => {
      env.ACME_YOTI_SDK_ID = MOCK_SDK_ID;
      env.ACME_YOTI_KEY = YOTI_KEY;
      env.ACME_YOTI_NOTIFICATION_KEY = yoti.publicKeyPem;
      env.ACME_DIDIT_KEY = DIDIT_KEY;
      env.ACME_DIDIT_WEBHOOK_SECRET = MOCK_WEBHOOK_SECRET;
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config as any).tenants.acme;
      acme.drivers.yoti = {
        sdkIdEnv: 'ACME_YOTI_SDK_ID',
        keyEnv: 'ACME_YOTI_KEY',
        notificationKeyEnv: 'ACME_YOTI_NOTIFICATION_KEY',
        apiUrl: yoti.apiUrl,
        serviceUrl: yoti.serviceUrl,
        pollMs: 100,
        costCap: { perDay: 1000, perMonth: 10000 },
      };
      acme.drivers.didit = {
        keyEnv: 'ACME_DIDIT_KEY',
        webhookSecretEnv: 'ACME_DIDIT_WEBHOOK_SECRET',
        workflows: {
          'id-document': ID_DOCUMENT_WORKFLOW,
          'age-estimation': AGE_ESTIMATION_WORKFLOW,
        },
        apiUrl: didit.apiUrl,
        pollMs: 100,
        costCap: { perDay: 2, perMonth: 10000 },
      };
      acme.apps.shop.profiles['commercial-only'] = {
        methods: ['yoti:digital-id', 'didit:id-document', 'yoti:age-estimation'],
      };
      acme.apps.shop.profiles['didit-only'] = { methods: ['didit:id-document'] };
    },
  });
});

afterAll(async () => {
  await h?.stop();
  yoti?.stop();
  didit?.stop();
});

async function handOver(method: string, profile = 'commercial-only') {
  const run = await startFlow(h, { subject: `email:${crypto.randomUUID()}@example.org`, profile });
  const methods = await run.b.post('/t/acme/f/continue');
  const page = await methods.text();
  const res = await run.b.post('/t/acme/f/method', { method });
  const html = res.status === 200 ? await res.text() : '';
  const url = (html.match(/content="0;url=([^"]+)"/)?.[1] ?? '').replaceAll('&amp;', '&');
  return { run, page, html, url };
}

/** The browser comes back from the provider and follows the service's redirects. */
async function comeBack(b: Browser, path: string): Promise<Response> {
  const back = await b.get(path);
  expect(back.status).toBe(303);
  expect(back.headers.get('location')).toBe(`${h.issuer}/f/return`);
  return b.get(back.headers.get('location') as string);
}

describe('yoti through the server', () => {
  test('the methods page offers both providers by name', async () => {
    const { page } = await handOver('yoti:digital-id');
    expect(page).toContain('value="yoti:digital-id"');
    expect(page).toContain('check with the Yoti app, handled by Yoti');
    expect(page).toContain('value="didit:id-document"');
    expect(page).toContain('check with an ID document, handled by Didit');
  });

  test('hand-over, signed notification, return: confirmed', async () => {
    const { run, html, url } = await handOver('yoti:digital-id');
    expect(html).toContain('Taking you to Yoti…');
    const session = yoti.sessions.at(-1)!;
    expect(url).toBe(`${yoti.serviceUrl}/?sessionId=${session.id}&sdkId=${MOCK_SDK_ID}`);
    expect(session.body.notification_url).toBe(`${ORIGIN}/t/acme/drivers/yoti/notify`);
    yoti.finish(session.id, 'COMPLETE');
    const notified = await h.fetch(`${ORIGIN}/t/acme/drivers/yoti/notify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await yoti.notification(session),
    });
    expect(notified.status).toBe(200);
    const done = await comeBack(run.b, `/t/acme/drivers/yoti/return?sessionId=${session.id}`);
    const code = codeFrom(done);
    expect(code).not.toBeNull();
    expect(await h.client.redeem(code as string, run)).toBe('confirmed');
  });

  test('a forged notification does not end the flow; the result read on return does', async () => {
    const { run } = await handOver('yoti:age-estimation');
    const session = yoti.sessions.at(-1)!;
    yoti.finish(session.id, 'FAIL');
    const body = JSON.parse(await yoti.notification(session));
    const forged = await h.fetch(`${ORIGIN}/t/acme/drivers/yoti/notify`, {
      method: 'POST',
      body: JSON.stringify({ ...body, state: 'COMPLETE' }),
    });
    expect(forged.status).toBe(404);
    const s = (await (await run.b.get('/t/acme/f/status')).json()) as { done: boolean };
    expect(s.done).toBe(false);
    const page = await comeBack(run.b, `/t/acme/drivers/yoti/return?sessionId=${session.id}`);
    // A failed estimate is no proof of being under 18: "try again", no block.
    expect(await page.text()).toContain('That didn&#x27;t work.');
  });
});

describe('didit through the server', () => {
  test('hand-over, signed webhook, return: confirmed; the session is deleted at Didit', async () => {
    h.clock.set(Date.parse('2026-12-08T10:00:00Z'));
    const { run, html, url } = await handOver('didit:id-document');
    expect(html).toContain('Taking you to Didit…');
    const session = didit.sessions.at(-1)!;
    expect(url).toStartWith('https://verify.didit.me/en/session/');
    expect(session.body.callback).toBe(`${ORIGIN}/t/acme/drivers/didit/return`);
    didit.finish(session.id, 'Approved');
    const w = didit.webhook(session, { nowSeconds: Math.floor(h.clock.now() / 1000) });
    const res = await h.fetch(`${ORIGIN}/t/acme/drivers/didit/webhook`, {
      method: 'POST',
      headers: w.headers,
      body: w.body,
    });
    expect(res.status).toBe(200);
    const done = await comeBack(
      run.b,
      `/t/acme/drivers/didit/return?verificationSessionId=${session.id}&status=Approved`,
    );
    const code = codeFrom(done);
    expect(await h.client.redeem(code as string, run)).toBe('confirmed');
    await Bun.sleep(50);
    expect(session.deleted).toBe(true);
  });

  test('a decision with evidence ends failed, and none of it is kept', async () => {
    h.clock.set(Date.parse('2026-12-09T10:00:00Z'));
    const { run } = await handOver('didit:id-document');
    const session = didit.sessions.at(-1)!;
    didit.finish(session.id, 'Approved', { evidence: true });
    const page = await comeBack(run.b, '/t/acme/drivers/didit/return');
    expect(await page.text()).toContain('That didn&#x27;t work.');
  });

  test('cost cap: reserved before the session is created; at the cap no session is created', async () => {
    h.clock.set(Date.parse('2026-12-10T10:00:00Z'));
    // perDay 2 for didit.
    const before = didit.sessions.length;
    await handOver('didit:id-document', 'didit-only');
    await handOver('didit:id-document', 'didit-only');
    expect(didit.sessions.length).toBe(before + 2);
    const third = await startFlow(h, {
      subject: `email:${crypto.randomUUID()}@example.org`,
      profile: 'didit-only',
    });
    const page = await (await third.b.post('/t/acme/f/continue')).text();
    expect(page).not.toContain('value="didit:id-document"');
    // Even a forced choice creates no session at Didit.
    await third.b.post('/t/acme/f/method', { method: 'didit:id-document' });
    expect(didit.sessions.length).toBe(before + 2);
  });
});

describe('no leak', () => {
  test('no evidence, provider handle or secret in output, MongoDB or Redis', async () => {
    const handles = [
      ...yoti.sessions.map((s) => s.id),
      ...didit.sessions.map((s) => s.id),
      MOCK_SDK_ID,
      YOTI_KEY,
      DIDIT_KEY,
      MOCK_WEBHOOK_SECRET,
    ];
    const out = h.output();
    for (const v of [...MARKERS, ...handles]) expect(out).not.toContain(v);
    for (const { name } of await h.db.listCollections().toArray()) {
      const docs = JSON.stringify(await h.db.collection(name).find({}).toArray());
      for (const v of [...MARKERS, ...handles]) expect(docs).not.toContain(v);
    }
    for (const k of await h.rawRedis.keys(`${h.redisPrefix}*`)) {
      const type = await h.rawRedis.type(k);
      const value =
        type === 'string'
          ? ((await h.rawRedis.getBuffer(k)) ?? Buffer.alloc(0)).toString('latin1')
          : '';
      for (const v of [...MARKERS, ...handles]) expect(k + value).not.toContain(v);
    }
  });
});
