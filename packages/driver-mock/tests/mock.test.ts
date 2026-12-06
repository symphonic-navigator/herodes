// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import type { DriverContext, Outcome, RouteHandler } from '@herodes/core';
import { MOCK_METHODS, MockDriver } from '../src/index.js';

async function setup(cfg: Record<string, unknown> = {}) {
  const reports: Array<[string, Outcome]> = [];
  const ctx: DriverContext = {
    tenant: 'acme',
    clock: { now: () => Date.now() },
    publicUrl: (p) => `https://age.example.org/t/acme/drivers/mock${p}`,
    attemptOf: async () => null,
    report: async (ref, outcome) => {
      reports.push([ref, outcome]);
    },
  };
  const driver = new MockDriver();
  await driver.configure(cfg, ctx);
  const routes = new Map<string, RouteHandler>();
  driver.routes({ get: (p, h) => routes.set(p, h), post: () => {} });
  const complete = routes.get('/complete') as RouteHandler;
  const flow = {
    tenant: 'acme',
    returnUrl: 'https://age.example.org/t/acme/f/return',
    requires: { zkp: false, doubleBlind: false },
  };
  return { driver, reports, complete, flow };
}

describe('mock driver', () => {
  test('declares its eight methods; only paid and paid-error are paid, only zkp is certified, ZKP and double-blind', () => {
    expect(MOCK_METHODS.map((m) => m.id)).toEqual([
      'pass',
      'fail',
      'error',
      'slow',
      'paid',
      'paid-error',
      'zkp',
      'broken',
    ]);
    expect(MOCK_METHODS.filter((m) => m.paid).map((m) => m.id)).toEqual(['paid', 'paid-error']);
    const zkp = MOCK_METHODS.find((m) => m.id === 'zkp');
    expect([zkp?.euCertified, zkp?.zkp, zkp?.doubleBlind]).toEqual([true, true, true]);
  });

  test('handoverOrigin serves the hand-over under another origin; anything but an origin is refused', async () => {
    const d = new MockDriver();
    const ctx = {
      tenant: 'acme',
      clock: { now: () => 0 },
      report: async () => {},
      publicUrl: (p: string) => `http://127.0.0.1:8080/t/acme/drivers/mock${p}`,
    };
    await d.configure({ handoverOrigin: 'http://localhost:8080' }, ctx as never);
    const h = await d.start(
      { tenant: 'acme', returnUrl: 'x', requires: { zkp: false, doubleBlind: false } } as never,
      'pass',
    );
    expect(
      h.kind === 'redirect' &&
        h.url.startsWith('http://localhost:8080/t/acme/drivers/mock/complete?ref='),
    ).toBe(true);
    for (const bad of ['http://localhost:8080/path', 'not a url', 42]) {
      await expect(
        new MockDriver().configure({ handoverOrigin: bad }, ctx as never),
      ).rejects.toThrow();
    }
  });

  test('mock:broken throws when the session starts', async () => {
    const { driver, flow } = await setup();
    await expect(driver.start(flow, 'broken')).rejects.toThrow();
  });

  test('each method reports its outcome once per completion and redirects back', async () => {
    const { driver, reports, complete, flow } = await setup();
    const expected: Record<string, Outcome> = {
      pass: 'adult',
      fail: 'not_adult',
      error: 'failed',
      paid: 'adult',
      zkp: 'adult',
    };
    for (const [method, outcome] of Object.entries(expected)) {
      const h = await driver.start(flow, method);
      expect(h.kind).toBe('redirect');
      if (h.kind !== 'redirect') return;
      expect(h.url).toBe(`https://age.example.org/t/acme/drivers/mock/complete?ref=${h.reference}`);
      const res = await complete(new Request(h.url));
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe(flow.returnUrl);
      expect(reports.at(-1)).toEqual([h.reference, outcome]);
    }
    expect(reports.length).toBe(5);
  });

  test('slow reports after its delay, not at completion', async () => {
    const { driver, reports, complete, flow } = await setup({ slowMs: 30 });
    const h = await driver.start(flow, 'slow');
    if (h.kind !== 'redirect') throw new Error('redirect expected');
    expect((await complete(new Request(h.url))).status).toBe(303);
    expect(reports.length).toBe(0);
    await Bun.sleep(60);
    expect(reports).toEqual([[h.reference, 'adult']]);
  });

  test('an unknown reference gets a 404 and no report', async () => {
    const { reports, complete } = await setup();
    const res = await complete(
      new Request(
        'https://age.example.org/t/acme/drivers/mock/complete?ref=AAAAAAAAAAAAAAAAAAAAAA',
      ),
    );
    expect(res.status).toBe(404);
    expect(reports.length).toBe(0);
  });

  test('refuses an unknown method and an invalid configuration', async () => {
    const { driver, flow } = await setup();
    await expect(driver.start(flow, 'nope')).rejects.toThrow();
    await expect(setup({ slowMs: -1 })).rejects.toThrow();
    await expect(setup({ colour: 'red' })).rejects.toThrow();
    await expect(setup({ costCap: { perDay: 1, perMonth: 1 } })).resolves.toBeDefined();
  });
});
