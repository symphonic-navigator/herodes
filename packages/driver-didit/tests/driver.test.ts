// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 10.2: the didit driver against the provider mock (documented shapes,
// not recorded; see fixtures/README.md).

import { describe, expect, test } from 'bun:test';
import type { DriverContext, Outcome, RouteHandler } from '@herodes/core';
import {
  canonicalJson,
  DIDIT_METHODS,
  DiditDriver,
  hasEvidence,
  isIsoAgeTemplate,
  SESSION_SECONDS,
  verdictOf,
} from '../src/index.js';
import {
  AGE_ESTIMATION_WORKFLOW,
  DiditMock,
  fixture,
  ID_DOCUMENT_WORKFLOW,
  KYC_WORKFLOW,
  MOCK_API_KEY,
  MOCK_WEBHOOK_SECRET,
} from './provider-mock.js';

const BASE = 'https://age.example.org/t/acme/drivers/didit';
const RETURN = 'https://age.example.org/t/acme/f/return';
const BARE = { publicUrl: (p: string) => `${BASE}${p}` } as DriverContext;
const ENV = { DIDIT_KEY: MOCK_API_KEY, DIDIT_SECRET: MOCK_WEBHOOK_SECRET };
const OK_CFG = {
  keyEnv: 'DIDIT_KEY',
  webhookSecretEnv: 'DIDIT_SECRET',
  workflows: { 'id-document': ID_DOCUMENT_WORKFLOW, 'age-estimation': AGE_ESTIMATION_WORKFLOW },
};

function context(clock: { now: () => number }, reports: Array<[string, Outcome]>): DriverContext {
  return {
    tenant: 'acme',
    clock,
    publicUrl: (p) => `${BASE}${p}`,
    attemptOf: async (req) => req.headers.get('x-test-attempt'),
    report: async (ref, outcome) => {
      reports.push([ref, outcome]);
    },
  };
}

async function setup(cfg: Record<string, unknown> = {}) {
  const mock = new DiditMock();
  const reports: Array<[string, Outcome]> = [];
  let now = 1_800_000_000_000;
  const driver = new DiditDriver(ENV, mock.fetch);
  await driver.configure(
    { ...OK_CFG, apiUrl: mock.apiUrl, costCap: { perDay: 10, perMonth: 100 }, ...cfg },
    context({ now: () => now }, reports),
  );
  const get = new Map<string, RouteHandler>();
  const post = new Map<string, RouteHandler>();
  driver.routes({ get: (p, h) => get.set(p, h), post: (p, h) => post.set(p, h) });
  const flow = { tenant: 'acme', returnUrl: RETURN, requires: { zkp: false, doubleBlind: false } };
  const webhook = (w: { body: string; headers: Record<string, string> }) =>
    (post.get('/webhook') as RouteHandler)(
      new Request(`${BASE}/webhook`, { method: 'POST', body: w.body, headers: w.headers }),
    );
  const back = (attempt: string | null) =>
    (get.get('/return') as RouteHandler)(
      new Request(`${BASE}/return?verificationSessionId=x&status=Approved`, {
        headers: attempt ? { 'x-test-attempt': attempt } : {},
      }),
    );
  return {
    mock,
    driver,
    reports,
    flow,
    webhook,
    back,
    nowSeconds: () => Math.floor(now / 1000),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function started(s: Awaited<ReturnType<typeof setup>>, method = 'id-document') {
  const h = await s.driver.start(s.flow, method);
  if (h.kind !== 'redirect') throw new Error('expected a redirect');
  const session = s.mock.sessions.at(-1);
  if (!session) throw new Error('no session');
  return { ...h, session };
}

const decisions = (s: Awaited<ReturnType<typeof setup>>) =>
  s.mock.requests.filter((r) => r.endsWith('/decision/')).length;

describe('didit driver: methods and configuration', () => {
  test('two paid methods, none EU-certified, ZKP or double-blind; assurance per method', () => {
    expect(DIDIT_METHODS.map((m) => [m.id, m.assurance])).toEqual([
      ['id-document', 'verified'],
      ['age-estimation', 'estimated'],
    ]);
    for (const m of DIDIT_METHODS) {
      expect(m).toMatchObject({ paid: true, euCertified: false, zkp: false, doubleBlind: false });
      expect(m.label).toBe('Didit');
    }
  });

  test('refuses to start unless every workflow is its ISO/IEC 27566-1 template with threshold 18', async () => {
    const mock = new DiditMock();
    mock.workflows.set('dddddddd-0000-4000-8000-000000000016', {
      ...fixture('workflow.json'),
      uuid: 'dddddddd-0000-4000-8000-000000000016',
      age_threshold: 16,
    });
    mock.workflows.set('dddddddd-0000-4000-8000-00000000000a', {
      ...fixture('workflow.json'),
      uuid: 'dddddddd-0000-4000-8000-00000000000a',
      age_threshold: undefined,
    });
    const bad: Array<Record<string, unknown>> = [
      { workflows: { 'id-document': KYC_WORKFLOW } },
      // The estimation template for the document method, and the other way round.
      { workflows: { 'id-document': AGE_ESTIMATION_WORKFLOW } },
      { workflows: { 'age-estimation': ID_DOCUMENT_WORKFLOW } },
      { workflows: { 'id-document': 'dddddddd-0000-4000-8000-000000000016' } },
      { workflows: { 'id-document': 'dddddddd-0000-4000-8000-00000000000a' } },
      // Unknown at Didit.
      { workflows: { 'id-document': 'eeeeeeee-0000-4000-8000-000000000000' } },
    ];
    for (const cfg of bad) {
      const d = new DiditDriver(ENV, mock.fetch);
      await expect(d.configure({ ...OK_CFG, apiUrl: mock.apiUrl, ...cfg }, BARE)).rejects.toThrow();
    }
    mock.down = false;
    await new DiditDriver(ENV, mock.fetch).configure({ ...OK_CFG, apiUrl: mock.apiUrl }, BARE);
  });

  test('age estimation needs its buffer threshold (default 25, configurable 18 to 30)', async () => {
    const mock = new DiditMock();
    const est = { workflows: { 'age-estimation': AGE_ESTIMATION_WORKFLOW }, apiUrl: mock.apiUrl };
    await new DiditDriver(ENV, mock.fetch).configure({ ...OK_CFG, ...est }, BARE);
    // The template at 18: refused by default, accepted when the operator sets 18.
    mock.workflows.set(AGE_ESTIMATION_WORKFLOW, {
      ...(mock.workflows.get(AGE_ESTIMATION_WORKFLOW) as Record<string, unknown>),
      age_threshold: 18,
    });
    await expect(
      new DiditDriver(ENV, mock.fetch).configure({ ...OK_CFG, ...est }, BARE),
    ).rejects.toThrow();
    await new DiditDriver(ENV, mock.fetch).configure(
      { ...OK_CFG, ...est, estimationThreshold: 18 },
      BARE,
    );
    for (const bad of [17, 31, 20.5, '25']) {
      await expect(
        new DiditDriver(ENV, mock.fetch).configure(
          { ...OK_CFG, ...est, estimationThreshold: bad },
          BARE,
        ),
      ).rejects.toThrow();
    }
  });

  test('Didit down at start: the server starts, and the workflow is checked before its first session', async () => {
    const mock = new DiditMock();
    const reports: Array<[string, Outcome]> = [];
    const ctx = context({ now: () => 1_800_000_000_000 }, reports);
    const flow = {
      tenant: 'acme',
      returnUrl: RETURN,
      requires: { zkp: false, doubleBlind: false },
    };
    mock.down = true;
    const ok = new DiditDriver(ENV, mock.fetch);
    await ok.configure({ ...OK_CFG, apiUrl: mock.apiUrl }, ctx);
    expect(ok.uncheckedWorkflows).toBe(2);
    await expect(ok.start(flow, 'id-document')).rejects.toThrow();
    mock.down = false;
    await ok.start(flow, 'id-document');
    expect(ok.uncheckedWorkflows).toBe(1);
    expect(mock.sessions).toHaveLength(1);
    // A KYC workflow found out after the start never gets a session.
    mock.down = true;
    const kyc = new DiditDriver(ENV, mock.fetch);
    await kyc.configure(
      { ...OK_CFG, workflows: { 'id-document': KYC_WORKFLOW }, apiUrl: mock.apiUrl },
      ctx,
    );
    mock.down = false;
    await expect(kyc.start(flow, 'id-document')).rejects.toThrow();
    await expect(kyc.start(flow, 'id-document')).rejects.toThrow();
    expect(mock.sessions).toHaveLength(1);
  });

  test('refuses missing secrets, unknown keys and malformed values', async () => {
    const mock = new DiditMock();
    const bad: unknown[] = [
      null,
      {},
      { ...OK_CFG, keyEnv: 'MISSING' },
      { ...OK_CFG, webhookSecretEnv: 'MISSING' },
      { ...OK_CFG, workflows: {} },
      { ...OK_CFG, workflows: { kyc: ID_DOCUMENT_WORKFLOW } },
      { ...OK_CFG, workflows: { 'id-document': 'not-a-uuid' } },
      { ...OK_CFG, threshold: 18 },
      { ...OK_CFG, apiUrl: 'http://verification.didit.me' },
      { ...OK_CFG, deleteSessions: 'yes' },
      { ...OK_CFG, pollMs: 1 },
    ];
    for (const cfg of bad) {
      await expect(
        new DiditDriver(ENV, mock.fetch).configure(
          typeof cfg === 'object' && cfg !== null ? { apiUrl: mock.apiUrl, ...cfg } : cfg,
          BARE,
        ),
      ).rejects.toThrow();
    }
  });

  test('the template recogniser', () => {
    const w = { ...fixture('workflow.json'), uuid: ID_DOCUMENT_WORKFLOW };
    expect(isIsoAgeTemplate(w, ID_DOCUMENT_WORKFLOW, 'id-document')).toBe(true);
    expect(isIsoAgeTemplate(w, ID_DOCUMENT_WORKFLOW, 'age-estimation')).toBe(false);
    expect(isIsoAgeTemplate(w, AGE_ESTIMATION_WORKFLOW, 'id-document')).toBe(false);
    expect(
      isIsoAgeTemplate(
        {
          uuid: ID_DOCUMENT_WORKFLOW,
          template_name: 'age verification (iso/iec 27566-1)',
          settings: { age_threshold: 18 },
        },
        ID_DOCUMENT_WORKFLOW,
        'id-document',
      ),
    ).toBe(true);
    // Two thresholds that disagree, or a second template: refuse.
    expect(
      isIsoAgeTemplate({ ...w, settings: { min_age: 21 } }, ID_DOCUMENT_WORKFLOW, 'id-document'),
    ).toBe(false);
    expect(
      isIsoAgeTemplate(
        { ...w, type: 'Age Estimation (ISO/IEC 27566-1)' },
        ID_DOCUMENT_WORKFLOW,
        'id-document',
      ),
    ).toBe(false);
    expect(
      isIsoAgeTemplate(
        { ...w, workflow_label: 'Age Verification (ISO/IEC 27566-1)', template: 'KYC' },
        ID_DOCUMENT_WORKFLOW,
        'id-document',
      ),
    ).toBe(false);
  });
});

describe('didit driver: sessions', () => {
  test('a session names the workflow of the method and nothing about the person', async () => {
    const s = await setup();
    for (const [method, wf] of [
      ['id-document', ID_DOCUMENT_WORKFLOW],
      ['age-estimation', AGE_ESTIMATION_WORKFLOW],
    ] as const) {
      const { session, url, reference } = await started(s, method);
      expect(session.body).toEqual({
        workflow_id: wf,
        vendor_data: reference,
        callback: `${BASE}/return`,
        callback_method: 'initiator',
      });
      expect(url).toStartWith('https://verify.didit.me/en/session/');
    }
  });

  test('a method without a workflow, an unknown method, or a ZKP/double-blind flow does not start', async () => {
    const s = await setup({ workflows: { 'id-document': ID_DOCUMENT_WORKFLOW } });
    await expect(s.driver.start(s.flow, 'age-estimation')).rejects.toThrow();
    await expect(s.driver.start(s.flow, 'kyc')).rejects.toThrow();
    await expect(
      s.driver.start({ ...s.flow, requires: { zkp: true, doubleBlind: false } }, 'id-document'),
    ).rejects.toThrow();
    await expect(
      s.driver.start({ ...s.flow, requires: { zkp: false, doubleBlind: true } }, 'id-document'),
    ).rejects.toThrow();
    expect(s.mock.sessions).toHaveLength(0);
  });

  test('Didit down: the start fails', async () => {
    const s = await setup();
    s.mock.down = true;
    await expect(s.driver.start(s.flow, 'id-document')).rejects.toThrow();
    expect(s.driver.openAttempts).toBe(0);
  });
});

describe('didit driver: webhooks', () => {
  test('a valid webhook reports exactly one outcome, read from the decision; the session is deleted', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'Approved');
    const w = s.mock.webhook(session, { nowSeconds: s.nowSeconds() });
    expect((await s.webhook(w)).status).toBe(200);
    expect(s.reports).toEqual([[reference, 'adult']]);
    expect((await s.webhook(w)).status).toBe(200);
    expect(s.reports).toHaveLength(1);
    expect(decisions(s)).toBe(1);
    await Bun.sleep(5);
    expect(session.deleted).toBe(true);
  });

  test('either signature header is enough: V2 over the canonical JSON, or the raw body', async () => {
    const s = await setup();
    const a = await started(s);
    s.mock.finish(a.session.id, 'Declined');
    const w = s.mock.webhook(a.session, { nowSeconds: s.nowSeconds() });
    const { 'x-signature': _raw, ...v2only } = w.headers;
    await s.webhook({ body: w.body, headers: v2only });
    const b = await started(s);
    s.mock.finish(b.session.id, 'Approved');
    const w2 = s.mock.webhook(b.session, { nowSeconds: s.nowSeconds() });
    const { 'x-signature-v2': _v2, ...rawOnly } = w2.headers;
    await s.webhook({ body: w2.body, headers: rawOnly });
    expect(s.reports).toEqual([
      [a.reference, 'not_adult'],
      [b.reference, 'adult'],
    ]);
  });

  test('a wrong or missing signature, or a stale timestamp, changes nothing and reads nothing', async () => {
    const s = await setup();
    const { session } = await started(s);
    s.mock.finish(session.id, 'Approved');
    const now = s.nowSeconds();
    const good = s.mock.webhook(session, { nowSeconds: now });
    const forged: Array<{ body: string; headers: Record<string, string> }> = [
      s.mock.webhook(session, { nowSeconds: now, secret: 'another-secret' }),
      { body: good.body, headers: { ...good.headers, 'x-signature-v2': '', 'x-signature': '' } },
      { body: good.body, headers: { 'x-timestamp': good.headers['x-timestamp'] as string } },
      // Body changed after signing (both headers kept).
      { body: good.body.replace('Approved', 'Declined'), headers: good.headers },
      // Too old, too far ahead, or no timestamp.
      s.mock.webhook(session, { nowSeconds: now - 301 }),
      s.mock.webhook(session, { nowSeconds: now + 301 }),
      { body: good.body, headers: { ...good.headers, 'x-timestamp': '' } },
      { body: 'not json', headers: good.headers },
    ];
    for (const w of forged) expect((await s.webhook(w)).status).toBe(404);
    expect(s.reports).toEqual([]);
    expect(decisions(s)).toBe(0);
  });

  test('the webhook is a trigger only: its claims are not the result', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'Declined');
    await s.webhook(
      s.mock.webhook(session, { nowSeconds: s.nowSeconds(), overrides: { status: 'Approved' } }),
    );
    expect(s.reports).toEqual([[reference, 'not_adult']]);
  });

  test('In Review waits; the final webhook reports', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'In Review');
    await s.webhook(s.mock.webhook(session, { nowSeconds: s.nowSeconds() }));
    expect(s.reports).toEqual([]);
    s.mock.finish(session.id, 'Approved');
    await s.webhook(s.mock.webhook(session, { nowSeconds: s.nowSeconds() }));
    expect(s.reports).toEqual([[reference, 'adult']]);
  });

  test('a decision with evidence (not an ISO template) reports failed', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'Approved', { evidence: true });
    await s.webhook(s.mock.webhook(session, { nowSeconds: s.nowSeconds() }));
    expect(s.reports).toEqual([[reference, 'failed']]);
  });
});

describe('didit driver: decisions', () => {
  const expected = {
    session: 's',
    reference: 'r',
    workflow: ID_DOCUMENT_WORKFLOW,
    method: 'id-document' as const,
  };
  const d = (status: string, extra: Record<string, unknown> = {}) =>
    verdictOf(
      { session_id: 's', vendor_data: 'r', workflow_id: ID_DOCUMENT_WORKFLOW, status, ...extra },
      expected,
    );

  test('status mapping, case-insensitive', () => {
    expect(d('Approved')).toBe('adult');
    expect(d('APPROVED')).toBe('adult');
    expect(d('Declined')).toBe('not_adult');
    // A declined estimate is no proof of being under 18: no block.
    expect(
      verdictOf(
        { session_id: 's', vendor_data: 'r', status: 'Declined' },
        { ...expected, method: 'age-estimation' },
      ),
    ).toBe('failed');
    for (const st of ['Abandoned', 'Expired', 'Kyc Expired', 'Something New']) {
      expect(d(st)).toBe('failed');
    }
    for (const st of ['Not Started', 'In Progress', 'Awaiting User', 'In Review', 'Resubmitted']) {
      expect(d(st)).toBe('pending');
    }
  });

  test('fails closed on another session, reference or workflow, and on evidence', () => {
    expect(d('Approved', { session_id: 'x' })).toBe('failed');
    expect(d('Approved', { vendor_data: 'x' })).toBe('failed');
    expect(d('Approved', { workflow_id: KYC_WORKFLOW })).toBe('failed');
    expect(d('Approved', { id_verifications: [{ date_of_birth: '1990-01-01' }] })).toBe('failed');
    expect(d('Approved', { liveness_checks: [{ age_estimation: 31.2 }] })).toBe('failed');
    expect(d('Approved', { x: 'https://media.example/face.jpg' })).toBe('failed');
    expect(verdictOf(null, expected)).toBe('failed');
  });

  test('evidence check: the documented ISO decision has none, an ordinary one has', () => {
    expect(hasEvidence(fixture('decision.json'))).toBe(false);
    expect(hasEvidence(fixture('decision-evidence.json'))).toBe(true);
    expect(hasEvidence({ expected_details: { first_name: null, date_of_birth: null } })).toBe(
      false,
    );
  });

  test('canonical JSON: keys sorted recursively, arrays kept, whole floats as integers', () => {
    expect(canonicalJson(JSON.parse('{"b":1.0,"a":[{"d":2,"c":"ü"}],"e":null}'))).toBe(
      '{"a":[{"c":"ü","d":2}],"b":1,"e":null}',
    );
  });

  test('the browser coming back reads the decision for the attempt its flow waits on', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'Approved');
    const res = await s.back(reference);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(RETURN);
    expect(s.reports).toEqual([[reference, 'adult']]);
    // The status in the return URL is ignored without a waiting flow.
    const other = await started(s);
    s.mock.finish(other.session.id, 'Approved');
    await s.back(null);
    expect(s.reports).toHaveLength(1);
  });

  test('In Review after the return: the poll reports once decided; expiry reports failed', async () => {
    const s = await setup();
    const a = await started(s);
    const b = await started(s);
    s.mock.finish(a.session.id, 'In Review');
    await s.back(a.reference);
    s.mock.finish(a.session.id, 'Declined');
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[a.reference, 'not_adult']]);
    s.advance(SESSION_SECONDS * 1000);
    await s.driver.pollOnce();
    expect(s.reports).toEqual([
      [a.reference, 'not_adult'],
      [b.reference, 'failed'],
    ]);
    expect(s.driver.openAttempts).toBe(0);
  });

  test('a cancelled attempt ignores its webhook and its session is deleted', async () => {
    const s = await setup();
    const { session, reference } = await started(s);
    s.driver.cancel(reference);
    await Bun.sleep(5);
    expect(session.deleted).toBe(true);
    s.mock.finish(session.id, 'Approved');
    expect((await s.webhook(s.mock.webhook(session, { nowSeconds: s.nowSeconds() }))).status).toBe(
      200,
    );
    expect(s.reports).toEqual([]);
  });

  test('deleteSessions: false keeps the session at Didit', async () => {
    const s = await setup({ deleteSessions: false });
    const { session, reference } = await started(s);
    s.mock.finish(session.id, 'Approved');
    await s.back(reference);
    await Bun.sleep(5);
    expect(session.deleted).toBeUndefined();
    expect(s.mock.requests.some((r) => r.startsWith('DELETE'))).toBe(false);
  });
});

describe('didit driver: hardening', () => {
  test('a stale signed body timestamp is refused even with a fresh header', async () => {
    const s = await setup();
    const { session } = await started(s);
    s.mock.finish(session.id, 'Approved');
    const now = s.nowSeconds();
    const w = s.mock.webhook(session, { nowSeconds: now, overrides: { timestamp: now - 3600 } });
    expect((await s.webhook(w)).status).toBe(404);
    expect(s.reports).toEqual([]);
  });

  test('a hand-over URL outside Didit is refused', async () => {
    const mock = new DiditMock();
    const evil = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await mock.fetch(input, init);
      if (new URL(String(input instanceof Request ? input.url : input)).pathname !== '/v3/session/')
        return res;
      const body = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, url: 'https://evil.example/phish' }), {
        status: 201,
      });
    }) as typeof fetch;
    const d = new DiditDriver(ENV, evil);
    await d.configure({ ...OK_CFG, apiUrl: mock.apiUrl }, context({ now: () => 0 }, []));
    await expect(
      d.start(
        { tenant: 'acme', returnUrl: RETURN, requires: { zkp: false, doubleBlind: false } },
        'id-document',
      ),
    ).rejects.toThrow();
  });

  test('a body over the cap is refused unread', async () => {
    const s = await setup();
    const res = await s.webhook({ body: `{"x":"${'a'.repeat(300_000)}"}`, headers: {} });
    expect(res.status).toBe(404);
  });

  test('after a restart (no attempt in memory) the return still lands on the flow', async () => {
    const s = await setup();
    const res = await s.back('unknown-attempt');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(RETURN);
  });
});
