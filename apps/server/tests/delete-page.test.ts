// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The hosted deletion page, spec 5.7: address → code → "Deleted.", with the
// same bytes whether or not a record existed; the derivation runs only after
// the code (M5); the code limits are shared with the flows (5.1).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  browser,
  type Harness,
  lastMailedCode,
  startFlow,
  startHarness,
  vouchedFlow,
} from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.stop();
});

/** Headers that may differ between two otherwise equal answers. */
function stableHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (k !== 'date') out[k] = v;
  });
  return out;
}

async function deleteViaPage(address: string, from = '192.0.2.1') {
  const b = browser(h, from);
  const form = await b.get('/t/acme/delete');
  expect(form.status).toBe(200);
  const derivationsBefore = h.derivations();
  const sent = await b.post('/t/acme/delete/email', { email: address });
  expect(sent.status).toBe(200);
  expect(await sent.text()).toContain('Check your inbox');
  expect(b.cookie()).toStartWith('__Host-d=');
  // M5: nothing is derived before the code is confirmed.
  expect(h.derivations()).toBe(derivationsBefore);
  const code = lastMailedCode(h, address) as string;
  const done = await b.post('/t/acme/delete/code', { code });
  expect(h.derivations()).toBe(derivationsBefore + 1);
  return { done, body: await done.text(), b };
}

describe('hosted deletion (spec 5.7)', () => {
  test('the form names no product and no service, and has no "Back"', async () => {
    const res = await browser(h).get('/t/acme/delete');
    const page = await res.text();
    expect(page).toContain('Delete your age confirmation');
    expect(page).toContain('action="/t/acme/delete/email"');
    expect(page).not.toContain('Acme Shop');
    expect(page).not.toContain('/f/back');
    expect(page.toLowerCase()).not.toContain('herodes');
    expect(res.headers.get('content-security-policy')).toContain("form-action 'self';");
  });

  test('deletes an existing record; "Deleted." is byte-identical with and without one', async () => {
    const address = 'delete-me@example.org';
    expect((await vouchedFlow(h, `email:${address}`, 'mock:pass')).result).toBe('confirmed');
    expect(await h.client.lookup(`email:${address}`)).toBe('confirmed');

    const existing = await deleteViaPage(address);
    const absent = await deleteViaPage('never-stored@example.org');
    expect(existing.done.status).toBe(200);
    expect(existing.body).toContain('Deleted.');
    expect(existing.body).toBe(absent.body);
    expect(stableHeaders(existing.done)).toEqual(stableHeaders(absent.done));
    expect(existing.b.cookie()).toBe('');
    expect(await h.client.lookup(`email:${address}`)).toBe('not_confirmed');
  });

  test('the mail is the deletion mail, not a flow mail', async () => {
    const address = 'mail-check@example.org';
    await deleteViaPage(address);
    const mail = h.outbox.filter((m) => m.to === address).at(-1);
    expect(mail?.subject).toBe('Your code to delete your age confirmation');
    expect(mail?.text).toContain('Nothing will be deleted.');
    expect(mail?.text.toLowerCase()).not.toContain('herodes');
  });

  test('a wrong code deletes nothing; five wrong codes use the code up', async () => {
    const address = 'wrong-code@example.org';
    expect((await vouchedFlow(h, `email:${address}`, 'mock:pass')).result).toBe('confirmed');
    const b = browser(h, '192.0.2.2');
    await b.post('/t/acme/delete/email', { email: address });
    const code = lastMailedCode(h, address) as string;
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i++) {
      const res = await b.post('/t/acme/delete/code', { code: wrong });
      expect(await res.text()).toContain('That code isn&#x27;t right.');
    }
    const fifth = await b.post('/t/acme/delete/code', { code: wrong });
    expect(await fifth.text()).toContain('Too many wrong tries.');
    const late = await b.post('/t/acme/delete/code', { code });
    expect(await late.text()).not.toContain('Deleted.');
    expect(await h.client.lookup(`email:${address}`)).toBe('confirmed');
    // "Send again" sends a new code to the same address, and that one works.
    const again = await b.post('/t/acme/delete/email', { again: '1' });
    expect(await again.text()).toContain('Check your inbox');
    const fresh = lastMailedCode(h, address) as string;
    expect(await (await b.post('/t/acme/delete/code', { code: fresh })).text()).toContain(
      'Deleted.',
    );
    expect(await h.client.lookup(`email:${address}`)).toBe('not_confirmed');
  });

  test('an expired deletion asks for the address again', async () => {
    const b = browser(h, '192.0.2.3');
    await b.post('/t/acme/delete/email', { email: 'slow@example.org' });
    const code = lastMailedCode(h, 'slow@example.org') as string;
    h.clock.advance(11 * 60_000);
    expect(await (await b.post('/t/acme/delete/code', { code })).text()).toContain(
      'This code has expired.',
    );
    h.clock.advance(30 * 60_000);
    const res = await b.post('/t/acme/delete/code', { code });
    expect(await res.text()).toContain('action="/t/acme/delete/email"');
  });

  test('an invalid address is refused without a mail', async () => {
    const before = h.outbox.length;
    const res = await browser(h).post('/t/acme/delete/email', { email: 'not an address' });
    expect(await res.text()).toContain('Please enter a valid email address.');
    expect(h.outbox.length).toBe(before);
  });

  test('a cross-site POST is refused like any unknown path', async () => {
    const res = await h.fetch(`${h.origin}/t/acme/delete/email`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-site',
      },
      body: 'email=x%40example.org',
    });
    expect(res.status).toBe(404);
  });

  test('a deletion does not touch a running flow in the same browser', async () => {
    const run = await startFlow(h, { subject: 'email:tab@example.org' });
    const flowCookie = run.b.cookie();
    expect(flowCookie).toStartWith('__Host-f=');
    const b = browser(h, '192.0.2.4');
    b.setCookie(flowCookie);
    const res = await b.post('/t/acme/delete/email', { email: 'tab@example.org' });
    expect(res.headers.get('set-cookie')).toStartWith('__Host-d=');
    await b.post('/t/acme/delete/code', { code: lastMailedCode(h, 'tab@example.org') as string });
    // The flow goes on as if nothing happened.
    const page = await (await run.b.post('/t/acme/f/continue')).text();
    expect(page).toContain('name="method"');
  });

  test('a refused send for another address keeps the running deletion', async () => {
    const b = browser(h, '192.0.2.5');
    await b.post('/t/acme/delete/email', { email: 'keep-me@example.org' });
    const cookie = b.cookie();
    const refused = await b.post('/t/acme/delete/email', { email: 'not an address' });
    expect(refused.headers.get('set-cookie')).toBeNull();
    h.failMail(true);
    const failed = await b.post('/t/acme/delete/email', { email: 'other-one@example.org' });
    h.failMail(false);
    expect(failed.headers.get('set-cookie')).toBeNull();
    expect(b.cookie()).toBe(cookie);
    const code = lastMailedCode(h, 'keep-me@example.org') as string;
    expect(await (await b.post('/t/acme/delete/code', { code })).text()).toContain('Deleted.');
  });
});
