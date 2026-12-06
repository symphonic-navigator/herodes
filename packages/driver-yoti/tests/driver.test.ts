// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 10.1: the yoti driver against the provider mock (documented shapes,
// not recorded; see fixtures/README.md).

import { describe, expect, test } from 'bun:test';
import type { DriverContext, Outcome, RouteHandler } from '@herodes/core';
import { SESSION_SECONDS, verdictOf, YOTI_METHODS, YotiDriver } from '../src/index.js';
import { MOCK_API_KEY, MOCK_SDK_ID, YotiMock } from './provider-mock.js';

const BASE = 'https://age.example.org/t/acme/drivers/yoti';
const RETURN = 'https://age.example.org/t/acme/f/return';
const BARE = { publicUrl: (p: string) => `${BASE}${p}` } as DriverContext;

async function setup(cfg: Record<string, unknown> = {}) {
  const mock = await new YotiMock().init();
  const env = {
    YOTI_SDK: MOCK_SDK_ID,
    YOTI_KEY: MOCK_API_KEY,
    YOTI_PEM: mock.publicKeyPem,
  };
  const reports: Array<[string, Outcome]> = [];
  let now = 1_800_000_000_000;
  const ctx: DriverContext = {
    tenant: 'acme',
    clock: { now: () => now },
    publicUrl: (p) => `${BASE}${p}`,
    attemptOf: async (req) => req.headers.get('x-test-attempt'),
    report: async (ref, outcome) => {
      reports.push([ref, outcome]);
    },
  };
  const driver = new YotiDriver(env, mock.fetch);
  await driver.configure(
    {
      sdkIdEnv: 'YOTI_SDK',
      keyEnv: 'YOTI_KEY',
      notificationKeyEnv: 'YOTI_PEM',
      apiUrl: mock.apiUrl,
      serviceUrl: mock.serviceUrl,
      costCap: { perDay: 10, perMonth: 100 },
      ...cfg,
    },
    ctx,
  );
  const get = new Map<string, RouteHandler>();
  const post = new Map<string, RouteHandler>();
  driver.routes({ get: (p, h) => get.set(p, h), post: (p, h) => post.set(p, h) });
  const flow = { tenant: 'acme', returnUrl: RETURN, requires: { zkp: false, doubleBlind: false } };
  const notify = (body: string) =>
    (post.get('/notify') as RouteHandler)(new Request(`${BASE}/notify`, { method: 'POST', body }));
  const back = (attempt: string | null) =>
    (get.get('/return') as RouteHandler)(
      new Request(`${BASE}/return?sessionId=whatever`, {
        headers: attempt ? { 'x-test-attempt': attempt } : {},
      }),
    );
  return {
    mock,
    driver,
    reports,
    flow,
    notify,
    back,
    env,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function started(s: Awaited<ReturnType<typeof setup>>, method = 'digital-id') {
  const h = await s.driver.start(s.flow, method);
  if (h.kind !== 'redirect') throw new Error('expected a redirect');
  const session = s.mock.sessions.at(-1);
  if (!session) throw new Error('no session');
  return { ...h, session };
}

describe('yoti driver: methods and configuration', () => {
  test('three paid methods, none EU-certified, ZKP or double-blind; assurance per method', () => {
    expect(YOTI_METHODS.map((m) => [m.id, m.assurance])).toEqual([
      ['digital-id', 'verified'],
      ['age-estimation', 'estimated'],
      ['id-document', 'verified'],
    ]);
    for (const m of YOTI_METHODS) {
      expect(m.paid).toBe(true);
      expect(m.euCertified).toBe(false);
      expect(m.zkp).toBe(false);
      expect(m.doubleBlind).toBe(false);
      expect(m.label).toBe('Yoti');
    }
  });

  test('refuses missing secrets, unknown keys, a bad key or an insecure API URL', async () => {
    const mock = await new YotiMock().init();
    const env = { S: MOCK_SDK_ID, K: MOCK_API_KEY, P: mock.publicKeyPem, BAD: 'not a pem' };
    const ok = { sdkIdEnv: 'S', keyEnv: 'K', notificationKeyEnv: 'P' };
    const bad: unknown[] = [
      null,
      {},
      { ...ok, sdkIdEnv: 'MISSING' },
      { ...ok, keyEnv: 'MISSING' },
      { ...ok, notificationKeyEnv: 'BAD' },
      { ...ok, notificationKeyEnv: 'MISSING' },
      { ...ok, sdkIdEnv: 'lower-case' },
      { ...ok, threshold: 21 },
      { ...ok, type: 'AGE' },
      { ...ok, apiUrl: 'http://age.yoti.com/api/v1' },
      { ...ok, apiUrl: 'https://user:pw@age.yoti.com/api/v1' },
      { ...ok, serviceUrl: 'ftp://age.yoti.com' },
      { ...ok, pollMs: 5 },
      { ...ok, estimationThreshold: 17 },
      { ...ok, estimationThreshold: 31 },
      { ...ok, estimationThreshold: 21.5 },
    ];
    for (const cfg of bad) {
      await expect(new YotiDriver(env).configure(cfg, BARE)).rejects.toThrow();
    }
    await new YotiDriver(env).configure(ok, BARE);
    await new YotiDriver(env).configure({ ...ok, estimationThreshold: 18 }, BARE);
  });
});

describe('yoti driver: sessions', () => {
  test('a session asks for one threshold of type OVER for exactly the chosen method (estimation: 25)', async () => {
    const s = await setup();
    for (const [method, key] of [
      ['digital-id', 'digital_id'],
      ['age-estimation', 'age_estimation'],
      ['id-document', 'doc_scan'],
    ] as const) {
      const { session, url, reference } = await started(s, method);
      const b = session.body;
      expect(b.type).toBe('OVER');
      expect(b[key]).toMatchObject({
        allowed: true,
        threshold: key === 'age_estimation' ? 25 : 18,
      });
      for (const other of ['digital_id', 'age_estimation', 'doc_scan']) {
        if (other !== key) expect(b[other]).toBeUndefined();
      }
      if (key === 'digital_id') expect(b.digital_id.age_estimation_allowed).toBe(false);
      expect(b.ttl).toBe(SESSION_SECONDS);
      expect(b.reference_id).toBe(reference);
      expect(b.callback).toEqual({ url: `${BASE}/return`, auto: true });
      expect(b.notification_url).toBe(`${BASE}/notify`);
      // Nothing about the flow, the app or the person goes to Yoti.
      expect(JSON.stringify(b)).not.toContain('f/return');
      expect(url).toBe(`${s.mock.serviceUrl}/?sessionId=${session.id}&sdkId=${MOCK_SDK_ID}`);
    }
  });

  test('refuses an unknown method and a flow that requires ZKP or double-blind', async () => {
    const s = await setup();
    await expect(s.driver.start(s.flow, 'selfie')).rejects.toThrow();
    await expect(
      s.driver.start({ ...s.flow, requires: { zkp: true, doubleBlind: false } }, 'digital-id'),
    ).rejects.toThrow();
    await expect(
      s.driver.start({ ...s.flow, requires: { zkp: false, doubleBlind: true } }, 'digital-id'),
    ).rejects.toThrow();
    expect(s.mock.sessions).toHaveLength(0);
  });

  test('a provider error or a missing session id fails the start', async () => {
    const s = await setup();
    s.mock.down = true;
    await expect(s.driver.start(s.flow, 'digital-id')).rejects.toThrow();
    expect(s.driver.openAttempts).toBe(0);
  });
});

describe('yoti driver: notifications', () => {
  test('a valid notification reports exactly one outcome, read from the result', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    const body = await s.mock.notification(session);
    expect((await s.notify(body)).status).toBe(200);
    expect(s.reports).toEqual([[reference, 'adult']]);
    // Yoti retries until it gets a 200: a repeat changes nothing.
    expect((await s.notify(body)).status).toBe(200);
    expect(s.reports).toHaveLength(1);
    expect(s.mock.requests.filter((r) => r.endsWith('/result'))).toHaveLength(1);
  });

  test('a wrong or missing signature changes nothing and reads nothing', async () => {
    const s = await setup();
    const { session } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    const good = JSON.parse(await s.mock.notification(session));
    const forged = [
      JSON.stringify({ ...good, signature: undefined }),
      JSON.stringify({ ...good, signature: '' }),
      JSON.stringify({ ...good, signature: Buffer.alloc(256, 7).toString('base64') }),
      JSON.stringify({ ...good, state: 'FAIL' }), // body changed after signing
      JSON.stringify({ ...good, reference_id: 'someone-else' }),
      'not json',
      JSON.stringify([good]),
    ];
    // Signed by another key.
    const other = await new YotiMock().init();
    other.sessions.push(session);
    forged.push(await other.notification(session));
    for (const body of forged) expect((await s.notify(body)).status).toBe(404);
    expect(s.reports).toEqual([]);
    expect(s.mock.requests.filter((r) => r.endsWith('/result'))).toHaveLength(0);
  });

  test('the notification is a trigger only: its claims are not the result', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'FAIL');
    // Correctly signed, but claiming success: the result says FAIL.
    await s.notify(await s.mock.notification(session, { state: 'COMPLETE', result: 'COMPLETE' }));
    expect(s.reports).toEqual([[reference, 'not_adult']]);
  });

  test('a pending result waits; a later notification reports', async () => {
    const s = await setup();
    const { session, reference } = await started(s, 'id-document');
    s.mock.finish(session.id, 'PROCESSING');
    await s.notify(await s.mock.notification(session));
    expect(s.reports).toEqual([]);
    s.mock.finish(session.id, 'COMPLETE');
    await s.notify(await s.mock.notification(session));
    expect(s.reports).toEqual([[reference, 'adult']]);
  });
});

describe('yoti driver: results', () => {
  test('status mapping', () => {
    const r = (status: string, extra: Record<string, unknown> = {}) =>
      verdictOf({ type: 'OVER', age: 18, reference_id: 'r', status, ...extra }, 'r', 'digital-id');
    expect(r('COMPLETE')).toBe('adult');
    expect(r('FAIL')).toBe('not_adult');
    // A failed estimate is no proof of being under 18: no block.
    expect(verdictOf({ status: 'FAIL', reference_id: 'r' }, 'r', 'age-estimation')).toBe('failed');
    expect(verdictOf({ status: 'FAIL', reference_id: 'r' }, 'r', 'id-document')).toBe('not_adult');
    // Only the method asked for.
    expect(r('COMPLETE', { method: 'DIGITAL_ID' })).toBe('adult');
    expect(r('COMPLETE', { method: 'AGE_ESTIMATION' })).toBe('failed');
    for (const st of ['ERROR', 'CANCELLED', 'EXPIRED', 'SOMETHING_NEW'])
      expect(r(st)).toBe('failed');
    for (const st of ['PENDING', 'IN_PROGRESS', 'PROCESSING']) expect(r(st)).toBe('pending');
    // Fail closed on anything that is not our threshold-only session.
    expect(r('COMPLETE', { age: 16 })).toBe('failed');
    expect(r('COMPLETE', { age: 42, type: 'AGE' })).toBe('failed');
    expect(r('COMPLETE', { reference_id: 'other' })).toBe('failed');
    expect(verdictOf(null, 'r', 'digital-id')).toBe('failed');
    expect(verdictOf('COMPLETE', 'r', 'digital-id')).toBe('failed');
    // Age estimation passes only at its own threshold (a buffer above 18).
    const est = (age: number, threshold?: number) =>
      verdictOf(
        { type: 'OVER', age, reference_id: 'r', status: 'COMPLETE' },
        'r',
        'age-estimation',
        threshold,
      );
    expect(est(25)).toBe('adult');
    expect(est(18)).toBe('failed');
    expect(est(21, 21)).toBe('adult');
  });

  test('the browser coming back reads the result for the attempt its flow waits on', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    const res = await s.back(reference);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(RETURN);
    expect(s.reports).toEqual([[reference, 'adult']]);
  });

  test('a return without a waiting flow reads nothing', async () => {
    const s = await setup();
    const { session } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    const res = await s.back(null);
    expect(res.status).toBe(303);
    expect(s.reports).toEqual([]);
    expect(s.mock.requests.filter((r) => r.endsWith('/result'))).toHaveLength(0);
  });

  test('pending after the return: the poll reports once the result is final', async () => {
    const s = await setup();
    const { session, reference } = await started(s, 'id-document');
    s.mock.finish(session.id, 'IN_PROGRESS');
    await s.back(reference);
    expect(s.reports).toEqual([]);
    s.mock.finish(session.id, 'COMPLETE');
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[reference, 'adult']]);
    expect(s.driver.openAttempts).toBe(0);
  });

  test('an attempt past its time reports failed', async () => {
    const s = await setup();
    const { reference } = await started(s);
    s.advance(SESSION_SECONDS * 1000);
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[reference, 'failed']]);
  });

  test('a cancelled attempt ignores its notification', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.driver.cancel(reference);
    s.mock.finish(session.id, 'COMPLETE');
    expect((await s.notify(await s.mock.notification(session))).status).toBe(200);
    expect(s.reports).toEqual([]);
  });

  test('Yoti unreachable on return: nothing reported, asked again by the poll', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    s.mock.down = true;
    await s.back(reference);
    expect(s.reports).toEqual([]);
    s.mock.down = false;
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[reference, 'adult']]);
  });

  test('after a restart (no attempt in memory) the return still lands on the flow', async () => {
    const s = await setup();
    const res = await s.back('unknown-attempt');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(RETURN);
  });
});

describe('yoti driver: notification hardening', () => {
  test('a notification naming another session for our reference is ignored', async () => {
    const s = await setup();
    const { session } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    await s.notify(await s.mock.notification(session, { session_key: 'other', id: 'other' }));
    expect(s.reports).toEqual([]);
  });

  test('a body over the cap is refused unread', async () => {
    const s = await setup();
    await started(s);
    const res = await s.notify(`{"x":"${'a'.repeat(70_000)}"}`);
    expect(res.status).toBe(404);
  });

  test("a notification signed in Python's default form (non-ASCII escaped) verifies", async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'COMPLETE');
    const body = await s.mock.notification(
      session,
      { check_type: 'Prüfung' },
      { asciiEscape: true },
    );
    expect((await s.notify(body)).status).toBe(200);
    expect(s.reports).toEqual([[reference, 'adult']]);
  });
});
