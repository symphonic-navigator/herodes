// SPDX-License-Identifier: MIT
//
// Task 8.1: the client suite passes against the reference client, and a
// deliberately broken client fails the matching check.

import { describe, expect, test } from 'bun:test';
import { createDacClient, MemoryJtiStore } from '@herodes/dac-client';
import { compactVerify, importJWK } from 'jose';
import { type ClientAdapter, type ClientUnderTest, formatReport, runClientSuite } from '../src';

const reference: ClientUnderTest = {
  create: (o) => createDacClient({ ...o, jtiStore: new MemoryJtiStore({ now: o.now }) }),
};

const failed = (report: Awaited<ReturnType<typeof runClientSuite>>) =>
  report.checks.filter((c) => c.status === 'fail').map((c) => c.id);

describe('client suite', () => {
  test('the reference client passes every check', async () => {
    const report = await runClientSuite(reference);
    if (!report.passed) console.log(formatReport(report));
    expect(failed(report)).toEqual([]);
    expect(report.checks.filter((c) => c.status === 'skip')).toEqual([]);
    expect(report.checks.length).toBeGreaterThan(20);
  });

  test('a client that accepts an extra claim fails client.reject.extra-claim', async () => {
    // Signs like the reference client, but checks only signature, req and state.
    const lax: ClientUnderTest = {
      async create(o) {
        const real = createDacClient({ ...o, jtiStore: new MemoryJtiStore({ now: o.now }) });
        const meta = `${new URL(o.issuer).origin}/.well-known/dac${new URL(o.issuer).pathname}`;
        const adapter: ClientAdapter = {
          startFlow: (p) => real.startFlow(p),
          lookup: (s) => real.lookup(s),
          async redeem(code, expect) {
            const { token_endpoint, jwks_uri } = await (await o.fetch(meta)).json();
            // A redeem assertion signed by hand, as a hurried integration would.
            const { SignJWT } = await import('jose');
            const key = await importJWK(o.privateJwk, 'ES256');
            const now = o.now();
            const assertion = await new SignJWT({ code })
              .setProtectedHeader({ alg: 'ES256', typ: 'dac-redeem+jwt', kid: o.kid })
              .setIssuer(o.appId)
              .setAudience(o.issuer)
              .setIssuedAt(now)
              .setExpirationTime(now + 60)
              .setJti(crypto.randomUUID().replace(/-/g, ''))
              .sign(key);
            const res = await o.fetch(token_endpoint, {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ assertion }).toString(),
            });
            if (res.status !== 200) throw new Error('refused');
            const jws = await res.text();
            const { keys } = await (await o.fetch(jwks_uri)).json();
            const { payload } = await compactVerify(jws, await importJWK(keys[0], 'ES256'));
            const p = JSON.parse(new TextDecoder().decode(payload));
            if (p.req !== expect.requestJti || p.state !== expect.state)
              throw new Error('mismatch');
            return p.result;
          },
        };
        return adapter;
      },
    };
    const report = await runClientSuite(lax);
    expect(report.passed).toBe(false);
    expect(failed(report)).toContain('client.reject.extra-claim');
    expect(report.checks.find((c) => c.id === 'client.redeem')?.status).toBe('pass');
  });

  test('a client that follows redirects fails client.no-redirect', async () => {
    const follows: ClientUnderTest = {
      create: (o) =>
        createDacClient({
          ...o,
          // Drops the client's redirect: 'error'.
          fetch: ((url: string, init: RequestInit) =>
            o.fetch(url, { ...init, redirect: 'follow' })) as typeof fetch,
          jtiStore: new MemoryJtiStore({ now: o.now }),
        }),
    };
    const report = await runClientSuite(follows);
    expect(failed(report)).toEqual(['client.no-redirect']);
  });
});
