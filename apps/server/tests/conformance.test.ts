// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 8.1: the DAC conformance service suite against Herodes, driven in
// process with the mock driver; and deliberately broken servers (one adding a
// claim to its answers, one honouring a code twice) fail the matching check.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { seconds } from '@herodes/core';
import {
  type ExitKind,
  formatReport,
  runServiceSuite,
  type ServiceTarget,
  type SuiteReport,
} from '@herodes/dac-conformance';
import { CompactSign, importJWK, type JWK } from 'jose';
import {
  browser,
  type Harness,
  ORIGIN,
  RETURN_URI,
  startHarness,
  testKeys,
  VECTOR_NOW,
  vectorKeys,
} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    edit: (config) => {
      // biome-ignore lint/suspicious/noExplicitAny: test configuration
      const acme = (config.tenants as any).acme;
      // Paid methods are never available, so `paid-only` has no method left.
      acme.drivers.mock.costCap = { perDay: 0, perMonth: 0 };
      acme.apps.shop.profiles['paid-only'] = { methods: ['mock:paid'] };
      acme.apps.shop.profiles['with-broken'] = { methods: ['mock:pass', 'mock:broken'] };
    },
  });
});
afterAll(async () => {
  await h.stop();
});

const METHOD: Partial<Record<ExitKind, string>> = {
  confirmed: 'mock:pass',
  not_old_enough: 'mock:fail',
  technical_failure: 'mock:error',
  outage: 'mock:broken',
};

/** Follows the flow in one in-process browser until the 303 to the return URI. */
async function drive(startUrl: string, end: ExitKind): Promise<string> {
  const b = browser(h);
  const path = (url: string) => url.replace(ORIGIN, '');
  let res = await b.get(path(startUrl));
  if (end === 'timeout') {
    h.clock.advance(16 * 60_000);
    res = await b.post('/t/acme/f/continue');
    h.clock.set(VECTOR_NOW * 1000);
  } else if (end !== 'abort') {
    res = await b.post('/t/acme/f/continue');
  }
  const method = METHOD[end];
  if (method) {
    res = await b.post('/t/acme/f/method', { method });
    // The mock's hand-over and its way back to the flow.
    for (let i = 0; i < 4 && res.status === 303; i++) {
      const loc = res.headers.get('location') as string;
      if (loc.startsWith(RETURN_URI)) break;
      res = await b.get(path(loc));
    }
  }
  // Every end but confirmed shows a page; the person follows its "Back" link.
  if (res.status !== 303) res = await b.post('/t/acme/f/back');
  if (res.status !== 303) throw new Error('no return');
  return res.headers.get('location') as string;
}

async function target(fetchImpl: typeof fetch = h.fetch as typeof fetch): Promise<ServiceTarget> {
  const k = await testKeys();
  return {
    metadataUrl: `${ORIGIN}/.well-known/dac/t/acme`,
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
    fetch: fetchImpl,
    now: () => seconds(h.clock),
    lookupRuns: 5,
  };
}

const failed = (report: SuiteReport) =>
  report.checks.filter((c) => c.status === 'fail').map((c) => c.id);

/** Re-signs an answer with the tenant key after `edit` changed its payload. */
async function resign(jws: string, edit: (p: Record<string, unknown>) => void): Promise<string> {
  const [h64, p64] = jws.split('.') as [string, string];
  const header = JSON.parse(Buffer.from(h64, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p64, 'base64url').toString());
  edit(payload);
  const key = (await testKeys()).service[0] as JWK;
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader(header)
    .sign(await importJWK(key, 'ES256'));
}

const isToken = (url: string) => url.endsWith('/dac/v1/token');

describe('service suite', () => {
  test('Herodes passes every check', async () => {
    const report = await runServiceSuite(await target());
    if (!report.passed) console.log(formatReport(report));
    expect(failed(report)).toEqual([]);
    expect(report.checks.filter((c) => c.status === 'skip')).toEqual([]);
    // Every end of DAC 6 ran.
    for (const end of ['confirmed', 'timeout', 'no_method', 'blocked', 'outage']) {
      expect(report.checks.find((c) => c.id === `flow.${end}.answer`)?.status).toBe('pass');
    }
  }, 120_000);

  test('a server that adds a claim to its answers fails the answer checks', async () => {
    const adding = (async (url: string, init?: RequestInit) => {
      const res = await h.fetch(url, init);
      if (!isToken(url) || res.status !== 200) return res;
      const body = await resign(await res.text(), (p) => {
        p.method = 'mock';
      });
      return new Response(body, { status: 200, headers: res.headers });
    }) as typeof fetch;
    const report = await runServiceSuite({ ...(await target(adding)), ends: ['confirmed'] });
    expect(failed(report)).toContain('flow.confirmed.answer');
    expect(report.checks.find((c) => c.id === 'flow.confirmed.answer')?.detail).toBe(
      'the answer does not match the answer schema: / additionalProperties',
    );
  }, 60_000);

  test('a server that honours a code twice fails token.single-use', async () => {
    const answered = new Map<string, Response>();
    const reusing = (async (url: string, init?: RequestInit) => {
      if (!isToken(url)) return h.fetch(url, init);
      const assertion = new URLSearchParams(String(init?.body)).get('assertion') ?? '';
      const code = JSON.parse(
        Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString() || '{}',
      ).code;
      const before = answered.get(code);
      if (before) return before.clone();
      const res = await h.fetch(url, init);
      if (res.status === 200) answered.set(code, res.clone());
      return res;
    }) as typeof fetch;
    const report = await runServiceSuite({ ...(await target(reusing)), ends: ['confirmed'] });
    expect(failed(report)).toEqual(['token.single-use', 'token.reject.replay']);
  }, 60_000);
});
