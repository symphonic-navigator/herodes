// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Milestone 11 review (blue team SF1): one person must not use up the cost
// cap for everyone. Paid sessions are limited per flow (2), per client address
// and per identifier per UTC day; past a limit, the flow no longer offers paid
// methods, exactly as at the cap.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type Harness, startFlow, startHarness } from './harness.js';

const PAID = 'value="mock:paid"';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    edit: (config) => {
      const c = config as {
        rateLimits: Record<string, number>;
        tenants: { acme: { apps: { shop: { profiles: Record<string, unknown> } } } };
      };
      c.tenants.acme.apps.shop.profiles.loop = { methods: ['mock:pass', 'mock:paid-error'] };
      c.rateLimits.paidPerClientPerDay = 4;
      c.rateLimits.paidPerIdentifierPerDay = 2;
    },
  });
});
afterAll(async () => {
  await h.stop();
});

/** Opens a flow from `client` and picks the paid method without finishing at the provider. */
async function pickPaid(subject: string, client: string) {
  const run = await startFlow(h, { subject }, h.client, undefined, client);
  const page = await (await run.b.post('/t/acme/f/continue')).text();
  expect(page).toContain(PAID);
  const res = await run.b.post('/t/acme/f/method', { method: 'mock:paid' });
  return { run, res };
}

describe('paid-session limits (spec 5.4)', () => {
  test('a flow starts at most two paid sessions; then paid methods are gone from its choice', async () => {
    const run = await startFlow(
      h,
      { subject: 'email:loop@example.org', profile: 'loop' },
      h.client,
      undefined,
      '198.51.100.1',
    );
    let page = await (await run.b.post('/t/acme/f/continue')).text();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(page).toContain('value="mock:paid-error"');
      // To the provider and back: a technical failure, then "Try again".
      let res = await run.b.post('/t/acme/f/method', { method: 'mock:paid-error' });
      while (res.status === 303) res = await run.b.get(res.headers.get('location') as string);
      expect(await res.text()).toContain('That didn&#x27;t work.');
      page = await (await run.b.post('/t/acme/f/methods')).text();
    }
    expect(page).not.toContain('value="mock:paid-error"');
    expect(page).toContain('value="mock:pass"');
  });

  test('per identifier and day: the third paid session for one address is refused, from any client', async () => {
    await pickPaid('email:same@example.org', '198.51.100.10');
    await pickPaid('email:same@example.org', '198.51.100.11');
    const { res } = await pickPaid('email:same@example.org', '198.51.100.12');
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).not.toContain(PAID);
    expect(page).toContain('value="mock:pass"');
  });

  test('per client address and day: past the limit, paid methods are refused for any address', async () => {
    for (const n of [1, 2, 3, 4]) await pickPaid(`email:client-${n}@example.org`, '198.51.100.20');
    const { res } = await pickPaid('email:client-5@example.org', '198.51.100.20');
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(PAID);
  });
});
