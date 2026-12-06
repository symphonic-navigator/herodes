// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Milestone 11 review (crypto review M1): a stored confirmation counts only for
// a profile that offers the method it came from, in flows and in lookups (which
// use the app's default profile). So `euCertifiedOnly`, `zkpOnly` and
// `doubleBlindOnly` limit accepted confirmations, not only the methods shown.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { codeFrom, type Harness, startFlow, startHarness, vouchedFlow } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    edit: (config) => {
      const c = config as {
        tenants: { acme: { apps: { shop: { profiles: Record<string, unknown> } } } };
      };
      c.tenants.acme.apps.shop.profiles.strict = { euCertifiedOnly: true, methods: ['mock:zkp'] };
      c.tenants.acme.apps.shop.profiles.failing = { methods: ['mock:fail'] };
    },
  });
});
afterAll(async () => {
  await h.stop();
});

/** Opens a flow for a vouched subject and tells whether it ended at once (confirmed) or showed methods. */
async function firstStep(
  subject: string,
  profile: string,
): Promise<'confirmed' | 'methods' | 'other'> {
  const run = await startFlow(h, { subject, profile });
  const res = await run.b.post('/t/acme/f/continue');
  if (res.status === 303) return 'confirmed';
  const page = await res.text();
  await run.b.post('/t/acme/f/back');
  return page.includes('name="method"') ? 'methods' : 'other';
}

async function confirmIn(subject: string, profile: string, method: string): Promise<string> {
  const run = await startFlow(h, { subject, profile });
  let res = await run.b.post('/t/acme/f/continue');
  expect(await res.text()).toContain('name="method"');
  res = await run.b.post('/t/acme/f/method', { method });
  if (res.status === 303) {
    res = await run.b.get(res.headers.get('location') as string);
    if (res.status === 303) res = await run.b.get(res.headers.get('location') as string);
  }
  const code = codeFrom(res);
  if (!code) throw new Error(`flow did not return a code (status ${res.status})`);
  return h.client.redeem(code, { requestJti: run.requestJti, state: run.state });
}

describe('confirmations are bound to the profile that accepts their method', () => {
  test('a confirmation from mock:pass does not count in a profile without mock:pass', async () => {
    const subject = 'email:commercial@example.org';
    expect((await vouchedFlow(h, subject, 'mock:pass')).result).toBe('confirmed');
    expect(await firstStep(subject, 'all')).toBe('confirmed');
    expect(await firstStep(subject, 'strict')).toBe('methods');
    expect(await h.client.lookup(subject)).toBe('confirmed');
  });

  test('a confirmation from mock:zkp in the strict profile does not count for the default profile', async () => {
    const subject = 'email:eu-only@example.org';
    expect(await confirmIn(subject, 'strict', 'mock:zkp')).toBe('confirmed');
    expect(await firstStep(subject, 'strict')).toBe('confirmed');
    expect(await firstStep(subject, 'all')).toBe('methods');
    // Lookups name no profile: the app's default profile ('all') decides.
    expect(await h.client.lookup(subject)).toBe('not_confirmed');
  });

  test('a not_adult result does not replace a live confirmation (blue team SF5)', async () => {
    const subject = 'email:keeps@example.org';
    expect((await vouchedFlow(h, subject, 'mock:pass')).result).toBe('confirmed');
    // In a profile the confirmation does not count for, a check says "not old enough".
    expect(await confirmIn(subject, 'failing', 'mock:fail').catch(() => 'not_confirmed')).toBe(
      'not_confirmed',
    );
    expect(await h.client.lookup(subject)).toBe('confirmed');
    expect(await firstStep(subject, 'all')).toBe('confirmed');
  });
});
