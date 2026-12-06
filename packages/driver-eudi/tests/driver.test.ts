// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 9.2: the eudi driver against the recorded verifier mock.

import { describe, expect, test } from 'bun:test';
import type { DriverContext, Outcome, RouteHandler } from '@herodes/core';
import { EUDI_METHODS, EudiDriver, SESSION_SECONDS } from '../src/index.js';
import { VerifierMock } from './verifier-mock.js';

const BASE = 'https://age.example.org/t/acme/drivers/eudi';
const RETURN = 'https://age.example.org/t/acme/f/return';

async function setup(
  cfg: Record<string, unknown> = {},
  requires = { zkp: false, doubleBlind: false },
) {
  const mock = new VerifierMock();
  const reports: Array<[string, Outcome]> = [];
  let now = 1_800_000_000_000;
  const ctx: DriverContext = {
    tenant: 'acme',
    clock: { now: () => now },
    publicUrl: (p) => `${BASE}${p}`,
    // The test's stand-in for the flow cookie: the core names the attempt the browser waits on.
    attemptOf: async (req) => req.headers.get('x-test-attempt'),
    report: async (ref, outcome) => {
      reports.push([ref, outcome]);
    },
  };
  const driver = new EudiDriver(mock.fetch);
  await driver.configure({ verifierUrl: 'http://verifier:8080', pollMs: 10_000, ...cfg }, ctx);
  const routes = new Map<string, RouteHandler>();
  driver.routes({ get: (p, h) => routes.set(p, h), post: () => {} });
  const flow = { tenant: 'acme', returnUrl: RETURN, requires };
  return {
    mock,
    driver,
    reports,
    flow,
    back: routes.get('/return')!,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function started(s: Awaited<ReturnType<typeof setup>>, method = 'av-app') {
  const h = await s.driver.start(s.flow, method);
  if (h.kind !== 'wallet') throw new Error('expected a wallet hand-over');
  return h;
}

describe('eudi driver: methods and configuration', () => {
  test('av-app and wallet: verified, EU-certified, free, no ZKP (v0.1.0); only av-app double-blind', () => {
    expect(EUDI_METHODS.map((m) => m.id)).toEqual(['av-app', 'wallet']);
    for (const m of EUDI_METHODS) {
      expect(m.assurance).toBe('verified');
      expect(m.euCertified).toBe(true);
      expect(m.paid).toBe(false);
      expect(m.zkp).toBe(false);
    }
    expect(EUDI_METHODS.map((m) => m.doubleBlind)).toEqual([true, false]);
  });

  test('refuses a configuration without a verifier, with unknown keys, or with a dangerous link scheme', async () => {
    const ctx = {} as DriverContext;
    const bad: unknown[] = [
      null,
      {},
      { verifierUrl: 'ftp://verifier' },
      { verifierUrl: 'http://verifier:8080?x=1' },
      { verifierUrl: 'http://user:pw@verifier:8080' },
      { verifierUrl: 'http://verifier:8080', trustedListUrl: 'https://tl.example' },
      { verifierUrl: 'http://verifier:8080', issuerChain: 'PEM' },
      { verifierUrl: 'http://verifier:8080', linkScheme: { 'av-app': 'javascript' } },
      { verifierUrl: 'http://verifier:8080', linkScheme: { 'av-app': 'https' } },
      { verifierUrl: 'http://verifier:8080', linkScheme: { other: 'openid4vp' } },
      { verifierUrl: 'http://verifier:8080', pollMs: 5 },
    ];
    for (const cfg of bad) {
      await expect(new EudiDriver().configure(cfg, ctx)).rejects.toThrow(TypeError);
    }
    await new EudiDriver().configure(
      { verifierUrl: 'http://verifier:8080', linkScheme: { wallet: 'eudi-openid4vp' } },
      ctx,
    );
  });
});

describe('eudi driver: start', () => {
  test('opens a cross-device and a same-device transaction; hands over both links', async () => {
    const s = await setup({ linkScheme: { 'av-app': 'av' } });
    const h = await started(s);
    expect(s.mock.transactions).toHaveLength(2);
    const [cross, same] = s.mock.transactions;
    expect(cross!.template).toBeUndefined();
    expect(same!.template).toBe(`${BASE}/return?response_code={RESPONSE_CODE}`);
    expect(cross!.nonce).not.toBe(same!.nonce);
    expect(h.crossDevice.startsWith('av://?client_id=')).toBe(true);
    expect(s.mock.find(h.crossDevice)).toBe(cross);
    expect(s.mock.find(h.sameDevice)).toBe(same);
    expect(h.sameDevice.startsWith('av://?client_id=')).toBe(true);
    expect(h.reference).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  test('a flow that requires ZKP is refused (no ZKP route at v0.1.0); wallet is refused for double-blind', async () => {
    const zkp = await setup({}, { zkp: true, doubleBlind: false });
    await expect(zkp.driver.start(zkp.flow, 'av-app')).rejects.toThrow();
    const db = await setup({}, { zkp: false, doubleBlind: true });
    await expect(db.driver.start(db.flow, 'wallet')).rejects.toThrow();
    await started(db, 'av-app');
    expect(zkp.mock.transactions).toHaveLength(0);
  });

  test('a sidecar that is down makes start throw (the core shows the failure page)', async () => {
    const s = await setup();
    s.mock.down = true;
    await expect(s.driver.start(s.flow, 'av-app')).rejects.toThrow();
    expect(s.driver.openAttempts).toBe(0);
  });
});

describe('eudi driver: cross-device polling', () => {
  test('polling ends the attempt when the result arrives, with exactly one report', async () => {
    const s = await setup();
    const h = await started(s);
    await s.driver.pollOnce();
    expect(s.reports).toEqual([]);
    s.mock.present(h.crossDevice, { ageOver18: true });
    await s.driver.pollOnce();
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[h.reference, 'adult']]);
    expect(s.driver.openAttempts).toBe(0);
  });

  test('not_adult and wallet errors are reported as such', async () => {
    const s = await setup();
    const a = await started(s);
    const b = await started(s, 'wallet');
    s.mock.present(a.crossDevice, { ageOver18: false });
    s.mock.present(b.crossDevice, { error: 'access_denied' });
    await s.driver.pollOnce();
    expect(new Map(s.reports)).toEqual(
      new Map([
        [a.reference, 'not_adult'],
        [b.reference, 'failed'],
      ]),
    );
  });

  test('a presentation with the wrong nonce or audience never confirms; the attempt fails when it expires (S4)', async () => {
    const s = await setup();
    const h = await started(s);
    s.mock.present(h.crossDevice, { ageOver18: true, nonce: 'other' });
    s.mock.present(h.crossDevice, { ageOver18: true, audience: 'x509_san_dns:evil.example' });
    await s.driver.pollOnce();
    expect(s.reports).toEqual([]);
    s.advance(SESSION_SECONDS * 1000);
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[h.reference, 'failed']]);
  });

  test('an unreachable sidecar changes nothing; polling resumes when it is back', async () => {
    const s = await setup();
    const h = await started(s);
    s.mock.present(h.crossDevice, { ageOver18: true });
    s.mock.down = true;
    await s.driver.pollOnce();
    expect(s.reports).toEqual([]);
    s.mock.down = false;
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[h.reference, 'adult']]);
  });

  test('the timer polls by itself while attempts are open', async () => {
    const s = await setup({ pollMs: 100 });
    const h = await started(s);
    s.mock.present(h.crossDevice, { ageOver18: true });
    for (let i = 0; i < 50 && s.reports.length === 0; i++) await Bun.sleep(20);
    expect(s.reports).toEqual([[h.reference, 'adult']]);
  });
});

describe('eudi driver: same-device', () => {
  test('the wallet returns to the browser of the flow: the result is read with its response code', async () => {
    const s = await setup();
    const h = await started(s);
    const { redirectUri } = s.mock.present(h.sameDevice, { ageOver18: true });
    expect(new URL(redirectUri!).searchParams.get('ref')).toBeNull();
    const res = await s.back(
      new Request(redirectUri!, { headers: { 'x-test-attempt': h.reference } }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(RETURN);
    expect(s.reports).toEqual([[h.reference, 'adult']]);
  });

  test('another browser (no flow waiting on this attempt) or a wrong response code changes nothing (S4)', async () => {
    const s = await setup();
    const h = await started(s);
    const other = await started(s);
    const { redirectUri } = s.mock.present(h.sameDevice, { ageOver18: true });
    const elsewhere = await s.back(new Request(redirectUri!));
    expect(elsewhere.status).toBe(303);
    // A browser whose flow waits on another attempt cannot read this one.
    await s.back(new Request(redirectUri!, { headers: { 'x-test-attempt': other.reference } }));
    const forged = new URL(redirectUri!);
    forged.searchParams.set('response_code', 'guess');
    await s.back(new Request(forged.href, { headers: { 'x-test-attempt': h.reference } }));
    expect(s.reports).toEqual([]);
    // The cross-device transaction is a different one: polling does not read this result.
    await s.driver.pollOnce();
    expect(s.reports).toEqual([]);
  });

  test('a sidecar that is down at the return: the code is kept and the poll loop reads it later', async () => {
    const s = await setup();
    const h = await started(s);
    const { redirectUri } = s.mock.present(h.sameDevice, { ageOver18: true });
    s.mock.down = true;
    await s.back(new Request(redirectUri!, { headers: { 'x-test-attempt': h.reference } }));
    expect(s.reports).toEqual([]);
    s.mock.down = false;
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[h.reference, 'adult']]);
  });

  test('a return without any flow and before any attempt is a plain 404', async () => {
    const s = await setup();
    expect((await s.back(new Request(`${BASE}/return?response_code=x`))).status).toBe(404);
  });
});

describe('eudi driver: attempts end', () => {
  test('cancel stops polling an abandoned attempt', async () => {
    const s = await setup();
    const h = await started(s);
    s.driver.cancel(h.reference);
    expect(s.driver.openAttempts).toBe(0);
    s.mock.present(h.crossDevice, { ageOver18: true });
    await s.driver.pollOnce();
    expect(s.reports).toEqual([]);
  });

  test('a report the core could not take is tried again on the next round', async () => {
    const s = await setup();
    const h = await started(s);
    s.mock.present(h.crossDevice, { ageOver18: true });
    let fail = true;
    const original = s.reports.push.bind(s.reports);
    s.reports.push = (...items) => {
      if (fail) {
        fail = false;
        throw new Error('redis down');
      }
      return original(...items);
    };
    await s.driver.pollOnce();
    expect(s.driver.openAttempts).toBe(1);
    await s.driver.pollOnce();
    expect(s.reports).toEqual([[h.reference, 'adult']]);
    expect(s.driver.openAttempts).toBe(0);
  });
});

describe('eudi driver: nothing leaks', () => {
  test('prints nothing, and reports carry only the reference and the outcome', async () => {
    const chunks: string[] = [];
    const restore: Array<() => void> = [];
    for (const stream of [process.stdout, process.stderr]) {
      const original = stream.write.bind(stream);
      stream.write = ((c: string | Uint8Array) => {
        chunks.push(String(c));
        return true;
      }) as typeof stream.write;
      restore.push(() => {
        stream.write = original;
      });
    }
    try {
      const s = await setup();
      const h = await started(s);
      s.mock.present(h.crossDevice, {
        ageOver18: true,
        extra: { birth_date: '1970-01-01', family_name: 'MARKER-NAME' },
      });
      s.mock.down = true;
      await s.driver.pollOnce();
      s.mock.down = false;
      await s.driver.pollOnce();
      expect(s.reports).toEqual([[h.reference, 'adult']]);
    } finally {
      for (const r of restore) r();
    }
    expect(chunks.join('')).toBe('');
  });
});
