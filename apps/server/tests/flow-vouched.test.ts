// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 5.5: records, the derivation gate, the semaphore and the vouched flow.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Binary } from 'mongodb';
import {
  codeFrom,
  type Harness,
  ISSUER,
  startFlow,
  startHarness,
  VECTOR_NOW,
  vouchedFlow,
} from './harness.js';

const DAY_MS = 86_400_000;

async function recordDocs(h: Harness, tenant = 'acme') {
  return h.db.collection(`records_${tenant}`).find({}).toArray();
}

describe('vouched flow', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.stop();
  });

  test('mock:pass writes a confirmation; the next flow is confirmed without a method choice', async () => {
    const first = await vouchedFlow(h, 'email:pass@example.org', 'mock:pass');
    expect(first.result).toBe('confirmed');
    expect(first.pages.length).toBe(1);
    expect(first.pages[0]).toContain('How would you like to confirm your age?');
    expect((await recordDocs(h)).length).toBe(1);

    const second = await vouchedFlow(h, 'email:pass@example.org', 'mock:pass');
    expect(second.result).toBe('confirmed');
    expect(second.pages).toEqual([]);
    expect((await recordDocs(h)).length).toBe(1);
  });

  test('mock:fail blocks for 24 hours; the block ends after them', async () => {
    const first = await vouchedFlow(h, 'email:young@example.org', 'mock:fail');
    expect(first.result).toBe('not_confirmed');
    expect(first.pages[1]).toContain('We couldn&#39;t confirm that you are 18 or older.');
    expect(first.pages[1]).toContain('If you think this is wrong, contact Acme Ltd:');

    h.clock.advance(DAY_MS - 1000);
    const blocked = await vouchedFlow(h, 'email:young@example.org', 'mock:pass');
    expect(blocked.result).toBe('not_confirmed');
    expect(blocked.pages.length).toBe(1);
    expect(blocked.pages[0]).toContain('You can try again in 24 hours.');

    h.clock.advance(1000);
    const after = await vouchedFlow(h, 'email:young@example.org', 'mock:pass');
    expect(after.result).toBe('confirmed');
    expect(after.pages[0]).toContain('How would you like to confirm your age?');
    h.clock.set(VECTOR_NOW * 1000);
  });

  test('mock:error writes nothing and offers another try', async () => {
    const before = (await recordDocs(h)).length;
    const run = await startFlow(h, { subject: 'email:error@example.org' });
    await run.b.post('/t/acme/f/continue');
    let res = await run.b.post('/t/acme/f/method', { method: 'mock:error' });
    res = await run.b.get(res.headers.get('location') as string);
    res = await run.b.get(res.headers.get('location') as string);
    const html = await res.text();
    expect(html).toContain('That didn&#39;t work.');
    expect(html).toContain('Nothing was saved.');
    expect(html).toContain('Choose another method');
    expect((await recordDocs(h)).length).toBe(before);

    // Choose another method, then pass.
    res = await run.b.post('/t/acme/f/methods');
    expect(await res.text()).toContain('How would you like to confirm your age?');
    res = await run.b.post('/t/acme/f/method', { method: 'mock:pass' });
    res = await run.b.get(res.headers.get('location') as string);
    res = await run.b.get(res.headers.get('location') as string);
    const code = codeFrom(res);
    expect(
      await h.client.redeem(code as string, { requestJti: run.requestJti, state: run.state }),
    ).toBe('confirmed');
  });

  test('every record is exactly { _id, c (169 bytes), x at UTC midnight } (M2)', async () => {
    const docs = await recordDocs(h);
    expect(docs.length).toBeGreaterThan(1);
    for (const d of docs) {
      expect(Object.keys(d).sort()).toEqual(['_id', 'c', 'x']);
      expect((d._id as unknown as Binary).buffer.length).toBe(32);
      expect((d.c as Binary).buffer.length).toBe(169);
      const x = d.x as Date;
      expect(x.getTime() % DAY_MS).toBe(0);
    }
    const indexes = await h.db.collection('records_acme').indexes();
    expect(indexes.some((i) => i.key.x === 1 && i.expireAfterSeconds === 0)).toBe(true);
  });

  test('a method the profile does not offer is not started', async () => {
    const run = await startFlow(h, { subject: 'email:offer@example.org' });
    await run.b.post('/t/acme/f/continue');
    const res = await run.b.post('/t/acme/f/method', { method: 'mock:zkp' });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('How would you like to confirm your age?');
  });

  test('a flow without a vouched subject stops at the identifier step until milestone 6', async () => {
    const run = await startFlow(h, {});
    const res = await run.b.post('/t/acme/f/continue');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Back to Acme Shop');
    expect(h.derivations()).toBeGreaterThan(0);
    const back = await run.b.post('/t/acme/f/back');
    const code = codeFrom(back);
    expect(
      await h.client.redeem(code as string, { requestJti: run.requestJti, state: run.state }),
    ).toBe('not_confirmed');
  });

  test('an idle flow times out with a page that still sends the person back (DAC 6)', async () => {
    const run = await startFlow(h, { subject: 'email:slowpoke@example.org' });
    h.clock.advance(15 * 60_000);
    const res = await run.b.post('/t/acme/f/continue');
    h.clock.set(VECTOR_NOW * 1000);
    const html = await res.text();
    expect(html).toContain('This took too long.');
    expect(html).toContain('Back to Acme Shop');
    const code = codeFrom(await run.b.post('/t/acme/f/back'));
    expect(
      await h.client.redeem(code as string, { requestJti: run.requestJti, state: run.state }),
    ).toBe('not_confirmed');
  });
});

describe('derivation gate (M5)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.stop();
  });

  test('Argon2id never runs before the signature is verified or the identifier is authenticated', async () => {
    // A lookup and a pushed request with a broken signature.
    const { client } = h;
    const before = h.derivations();
    const bad = (path: string) =>
      h.fetch(`${ISSUER}/dac/v1/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'request=eyJhbGciOiJFUzI1NiJ9.e30.AAAA',
      });
    expect((await bad('lookup')).status).toBe(400);
    expect((await bad('delete')).status).toBe(400);
    expect(h.derivations()).toBe(before);

    // A vouched flow: nothing at par or start, one derivation after "Confirm my age".
    const run = await startFlow(h, { subject: 'email:gate@example.org' });
    expect(h.derivations()).toBe(before);
    await run.b.post('/t/acme/f/continue');
    expect(h.derivations()).toBe(before + 1);

    // A valid lookup derives once, after verification.
    await client.lookup('email:gate@example.org');
    expect(h.derivations()).toBe(before + 2);
  });
});

describe('semaphore overflow', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({
      edit: (c) => {
        c.derivation = { concurrency: 1, queue: 0 };
      },
    });
  });
  afterAll(async () => {
    await h.stop();
  });

  test('browser gets the busy page and the API 503, both after the floor', async () => {
    const run = await startFlow(h, { subject: 'email:busy@example.org' });
    let release!: () => void;
    const held = h.core.semaphore.run(() => new Promise<void>((r) => (release = r)));
    try {
      let t = performance.now();
      const page = await run.b.post('/t/acme/f/continue');
      expect(performance.now() - t).toBeGreaterThanOrEqual(249);
      expect(page.status).toBe(503);
      const html = await page.text();
      expect(html).toContain('Too many people at once.');
      expect(html).toContain('Back to Acme Shop');

      t = performance.now();
      const err = await h.client.lookup('email:busy@example.org').catch((e) => e);
      expect(performance.now() - t).toBeGreaterThanOrEqual(249);
      expect(err.status).toBe(503);
    } finally {
      release();
      await held;
    }
    // Once free, the same flow continues.
    const res = await run.b.post('/t/acme/f/continue');
    expect(await res.text()).toContain('How would you like to confirm your age?');
  });
});

describe('re-verification, refresh, paid block, no records', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({
      edit: (c) => {
        // biome-ignore lint/suspicious/noExplicitAny: test configuration
        const acme = (c as any).tenants.acme;
        acme.reverifyDays = 365;
        acme.paidBlockDays = 30;
        acme.apps.other.rememberConfirmations = false;
      },
    });
  });
  afterAll(async () => {
    await h.stop();
  });

  test('a confirmation older than reverifyDays goes to method choice again', async () => {
    await vouchedFlow(h, 'email:old@example.org', 'mock:pass');
    h.clock.advance(364 * DAY_MS);
    expect((await vouchedFlow(h, 'email:old@example.org', 'mock:pass')).pages).toEqual([]);
    h.clock.advance(DAY_MS);
    expect(await h.client.lookup('email:old@example.org')).toBe('not_confirmed');
    const again = await vouchedFlow(h, 'email:old@example.org', 'mock:pass');
    expect(again.pages[0]).toContain('How would you like to confirm your age?');
    h.clock.set(VECTOR_NOW * 1000);
  });

  test('a paid block hides paid methods after the free block has ended', async () => {
    await vouchedFlow(h, 'email:paidblock@example.org', 'mock:fail');
    h.clock.advance(2 * DAY_MS);
    const run = await startFlow(h, { subject: 'email:paidblock@example.org' });
    const html = await (await run.b.post('/t/acme/f/continue')).text();
    h.clock.set(VECTOR_NOW * 1000);
    expect(html).toContain('Test: pass');
    expect(html).not.toContain('Test: paid');
  });

  test('rememberConfirmations: false stores no confirmation and asks every time', async () => {
    const before = (await recordDocs(h)).length;
    const first = await vouchedFlow(
      h,
      'email:noremember@example.org',
      'mock:pass',
      h.otherClient,
      'https://other.example.com/back',
    );
    expect(first.result).toBe('confirmed');
    expect((await recordDocs(h)).length).toBe(before);
    const second = await vouchedFlow(
      h,
      'email:noremember@example.org',
      'mock:pass',
      h.otherClient,
      'https://other.example.com/back',
    );
    expect(second.pages.length).toBe(1);
    expect(await h.otherClient.lookup('email:noremember@example.org')).toBe('not_confirmed');
    // A confirmation made in another app is not used either.
    await vouchedFlow(h, 'email:elsewhere@example.org', 'mock:pass');
    expect(await h.client.lookup('email:elsewhere@example.org')).toBe('confirmed');
    expect(await h.otherClient.lookup('email:elsewhere@example.org')).toBe('not_confirmed');
  });
});

describe('inactivity refresh (spec 4.3)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.stop();
  });

  test('a hit moves x only when the new expiry is more than 30 days later', async () => {
    await vouchedFlow(h, 'email:refresh@example.org', 'mock:pass');
    const expiry = async () => ((await recordDocs(h))[0]!.x as Date).getTime();
    const x0 = await expiry();
    h.clock.advance(30 * DAY_MS);
    await h.client.lookup('email:refresh@example.org');
    expect(await expiry()).toBe(x0);
    h.clock.advance(DAY_MS);
    await vouchedFlow(h, 'email:refresh@example.org', 'mock:pass');
    expect(await expiry()).toBe(x0 + 31 * DAY_MS);
    h.clock.set(VECTOR_NOW * 1000);
  });
});

describe('tenant separation (spec 11)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({
      edit: (c, env) => {
        // biome-ignore lint/suspicious/noExplicitAny: test configuration
        const tenants = (c as any).tenants;
        tenants.beta = structuredClone(tenants.acme);
        tenants.beta.secretEnv = 'HERODES_BETA_SECRET';
        env.HERODES_BETA_SECRET = Buffer.alloc(32, 3).toString('base64url');
      },
    });
  });
  afterAll(async () => {
    await h.stop();
  });

  test('the same subject has a different lookup id per tenant, and no cross reads', async () => {
    await vouchedFlow(h, 'email:both@example.org', 'mock:pass');
    const acme = await recordDocs(h, 'acme');
    expect(acme.length).toBe(1);
    expect(await recordDocs(h, 'beta')).toEqual([]);
    // The beta issuer is a different audience: acme's client cannot talk to it.
    const res = await h.fetch('https://age.example.org/.well-known/dac/t/beta');
    expect(((await res.json()) as { issuer: string }).issuer).toBe(
      'https://age.example.org/t/beta',
    );
    const beta = h.core.tenant('beta');
    const acmeTenant = h.core.tenant('acme');
    expect(beta?.prefix).not.toBe(acmeTenant?.prefix);
    expect(Buffer.from(beta?.redisKey ?? []).equals(Buffer.from(acmeTenant?.redisKey ?? []))).toBe(
      false,
    );
  });
});
