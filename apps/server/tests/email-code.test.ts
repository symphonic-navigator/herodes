// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 6.2: email confirmation by code (spec 3.1 step 3, 5.2, S1).

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  type Browser,
  codeFrom,
  type Harness,
  lastMailedCode,
  startFlow,
  startHarness,
  VECTOR_NOW,
} from './harness.js';

/** Starts a flow without a subject and walks it to the email page. */
async function toEmailPage(h: Harness, params: { confirmEmail?: string } = {}) {
  const run = await startFlow(h, params);
  const res = await run.b.post('/t/acme/f/continue');
  expect(res.status).toBe(200);
  return { ...run, html: await res.text() };
}

async function sendTo(b: Browser, email: string): Promise<string> {
  const res = await b.post('/t/acme/f/email', { email });
  expect(res.status).toBe(200);
  return res.text();
}

async function enter(b: Browser, code: string): Promise<Response> {
  return b.post('/t/acme/f/code', { code });
}

function wrong(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

describe('email confirmation', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.stop();
  });
  beforeEach(() => {
    h.clock.set(VECTOR_NOW * 1000);
    h.failMail(false);
  });

  test('address → code → methods → confirmed; derivation only after the code (M5)', async () => {
    const run = await toEmailPage(h);
    expect(run.html).toContain('Confirm your age for Acme Shop');
    expect(run.html).toContain('name="email"');
    const before = h.derivations();

    const page = await sendTo(run.b, '  Person@Example.org ');
    expect(page).toContain('Check your inbox');
    expect(page).toContain('We sent a six-digit code to person@example.org.');
    expect(h.derivations()).toBe(before);

    const mail = h.outbox.at(-1);
    expect(mail?.to).toBe('person@example.org');
    expect(mail?.subject).toBe('Your code for Acme Shop');
    expect(mail?.text).toContain('Acme Shop');
    expect(mail?.text).not.toMatch(/https?:|www\.|<a |herodes/i);
    const code = lastMailedCode(h, 'person@example.org') as string;
    expect(code).toMatch(/^[0-9]{6}$/);

    const bad = await enter(run.b, wrong(code));
    expect(await bad.text()).toContain('That code isn&#x27;t right.');
    expect(h.derivations()).toBe(before);

    const ok = await enter(run.b, `${code.slice(0, 3)} ${code.slice(3)}`);
    expect(await ok.text()).toContain('How would you like to confirm your age?');
    expect(h.derivations()).toBe(before + 1);

    let res = await run.b.post('/t/acme/f/method', { method: 'mock:pass' });
    res = await run.b.get(res.headers.get('location') as string);
    res = await run.b.get(res.headers.get('location') as string);
    const answer = await h.client.redeem(codeFrom(res) as string, {
      requestJti: run.requestJti,
      state: run.state,
    });
    expect(answer).toBe('confirmed');
    // Stored under the confirmed address: an app that knows it can look it up.
    expect(await h.client.lookup('email:person@example.org')).toBe('confirmed');
  });

  test('a code is valid for 10 minutes', async () => {
    const run = await toEmailPage(h);
    await sendTo(run.b, 'late@example.org');
    const code = lastMailedCode(h, 'late@example.org') as string;
    h.clock.advance(10 * 60_000);
    const res = await enter(run.b, code);
    expect(await res.text()).toContain('This code has expired. Send a new one.');
  });

  test('five wrong attempts exhaust the code, even the right one afterwards', async () => {
    const run = await toEmailPage(h);
    await sendTo(run.b, 'guess@example.org');
    const code = lastMailedCode(h, 'guess@example.org') as string;
    for (let i = 0; i < 4; i++) {
      expect(await (await enter(run.b, wrong(code))).text()).toContain(
        'That code isn&#x27;t right.',
      );
    }
    expect(await (await enter(run.b, wrong(code))).text()).toContain('Too many wrong tries.');
    expect(await (await enter(run.b, code)).text()).toContain('Too many wrong tries.');
    // A new code starts a new budget.
    await run.b.post('/t/acme/f/email');
    const next = lastMailedCode(h, 'guess@example.org') as string;
    expect(await (await enter(run.b, next)).text()).toContain(
      'How would you like to confirm your age?',
    );
  });

  test('parallel guesses share the budget of five', async () => {
    const run = await toEmailPage(h);
    await sendTo(run.b, 'parallel@example.org');
    const code = lastMailedCode(h, 'parallel@example.org') as string;
    await Promise.all(Array.from({ length: 12 }, () => enter(run.b, wrong(code))));
    expect(await (await enter(run.b, code)).text()).toContain('Too many wrong tries.');
  });

  test('a new code invalidates the old one', async () => {
    const run = await toEmailPage(h);
    await sendTo(run.b, 'twice@example.org');
    const first = lastMailedCode(h, 'twice@example.org') as string;
    const again = await run.b.post('/t/acme/f/email');
    expect(await again.text()).toContain('We sent a six-digit code to twice@example.org.');
    const second = lastMailedCode(h, 'twice@example.org') as string;
    if (first !== second) {
      expect(await (await enter(run.b, first)).text()).toContain('That code isn&#x27;t right.');
    }
    expect(await (await enter(run.b, second)).text()).toContain(
      'How would you like to confirm your age?',
    );
  });

  test('one flow sends at most three codes', async () => {
    const run = await toEmailPage(h);
    await sendTo(run.b, 'many@example.org');
    await run.b.post('/t/acme/f/email');
    await run.b.post('/t/acme/f/email');
    const sent = h.outbox.filter((m) => m.to === 'many@example.org').length;
    const fourth = await run.b.post('/t/acme/f/email');
    expect(await fourth.text()).toContain('We have sent you enough codes for now.');
    expect(h.outbox.filter((m) => m.to === 'many@example.org').length).toBe(sent);
  });

  test('parallel sends share the limit of three codes', async () => {
    const run = await toEmailPage(h);
    const before = h.outbox.length;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        run.b.post('/t/acme/f/email', { email: 'burst@example.org' }),
      ),
    );
    expect(h.outbox.length - before).toBe(3);
    // The code the flow keeps is one that was mailed, and it works.
    const mailed = h.outbox.slice(before).map((m) => /\b(\d{6})\b/.exec(m.text)?.[1]);
    const page = await run.b.get('/t/acme/f');
    expect(await page.text()).toContain('Check your inbox');
    let confirmed = false;
    for (const code of new Set(mailed)) {
      const html = await (await enter(run.b, code as string)).text();
      if (html.includes('How would you like to confirm your age?')) confirmed = true;
      if (confirmed) break;
    }
    expect(confirmed).toBe(true);
  });

  test('all codes used up, then another address: says so instead of "use the last one"', async () => {
    const run = await toEmailPage(h);
    await sendTo(run.b, 'used-up@example.org');
    await run.b.post('/t/acme/f/email');
    await run.b.post('/t/acme/f/email');
    await run.b.post('/t/acme/f/address');
    expect(await sendTo(run.b, 'other@example.org')).toContain(
      'We have sent you enough codes for this check.',
    );
  });

  test('a flow POST from another origin is refused (Sec-Fetch-Site, Origin)', async () => {
    const run = await toEmailPage(h);
    const post = (headers: Record<string, string>) =>
      h.fetch('https://age.example.org/t/acme/f/back', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: run.b.cookie(),
          ...headers,
        },
      });
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(404);
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(404);
    expect((await post({ origin: 'https://shop.example.org' })).status).toBe(404);
    // The flow lives on; from its own origin, back works.
    expect((await post({ 'sec-fetch-site': 'same-origin' })).status).toBe(303);
  });

  test('"Use another address" goes back to the address', async () => {
    const run = await toEmailPage(h);
    const page = await sendTo(run.b, 'typo@example.orf');
    expect(page).toContain('Use another address');
    const back = await run.b.post('/t/acme/f/address');
    expect(await back.text()).toContain('name="email"');
    await sendTo(run.b, 'typo@example.org');
    const code = lastMailedCode(h, 'typo@example.org') as string;
    expect(await (await enter(run.b, code)).text()).toContain(
      'How would you like to confirm your age?',
    );
  });

  test('anything but one plain address is refused before a mail is sent', async () => {
    const run = await toEmailPage(h);
    const sent = h.outbox.length;
    for (const bad of [
      '',
      'no-at-sign',
      'a@b',
      'a@b.org, c@d.org',
      'a@b.org;c@d.org',
      'Name <a@b.org>',
      'a@b.org\r\nBcc: c@d.org',
      `${'x'.repeat(320)}@example.org`,
    ]) {
      expect(await sendTo(run.b, bad)).toContain('Please enter a valid email address.');
    }
    expect(h.outbox.length).toBe(sent);
  });

  test('a failed send says so and the person can try again', async () => {
    const run = await toEmailPage(h);
    h.failMail(true);
    expect(await sendTo(run.b, 'down@example.org')).toContain('We couldn&#x27;t send the code.');
    h.failMail(false);
    expect(await sendTo(run.b, 'down@example.org')).toContain('Check your inbox');
  });

  test('confirm_email: shown read-only; a posted address is ignored', async () => {
    const run = await toEmailPage(h, { confirmEmail: 'Known@Example.org' });
    expect(run.html).toContain('value="known@example.org"');
    expect(run.html).toContain('readOnly=""');
    expect(run.html).not.toContain('name="email"');
    const page = await sendTo(run.b, 'attacker@example.org');
    expect(page).toContain('We sent a six-digit code to known@example.org.');
    expect(page).not.toContain('Use another address');
    expect(h.outbox.some((m) => m.to === 'attacker@example.org')).toBe(false);
    // "Use another address" does nothing for a fixed address.
    expect(await (await run.b.post('/t/acme/f/address')).text()).toContain('Check your inbox');
    const code = lastMailedCode(h, 'known@example.org') as string;
    expect(await (await enter(run.b, code)).text()).toContain(
      'How would you like to confirm your age?',
    );
  });

  test('a pushed request with confirm_email that is not one address is refused', async () => {
    for (const bad of ['not an address', 'a@b.org, c@d.org']) {
      await expect(
        h.client.startFlow({
          returnUri: 'https://shop.example.com/age/return',
          state: `state-${crypto.randomUUID()}`,
          confirmEmail: bad,
        }),
      ).rejects.toThrow();
    }
  });

  test('a code typed into a flow that is not waiting for one changes nothing', async () => {
    const run = await startFlow(h, { subject: 'email:vouched@example.org' });
    const res = await enter(run.b, '123456');
    expect(await res.text()).toContain('Adults only.');
  });
});
