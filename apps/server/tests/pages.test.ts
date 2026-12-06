// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 6.1: the hosted pages (spec 7): headers, the rules of 7.1, the copy of
// docs/copy.md, the blocking variants (7.2) and the complaint path (7.3).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { PageContext, PageName } from '@herodes/core';
import { ASSETS } from '../src/assets.js';
import { CSP, csp, type PageView, pageHeaders, renderPage } from '../src/pages/render.js';
import { browser, type Harness, ORIGIN, startFlow, startHarness } from './harness.js';

const CTX: PageContext = {
  tenant: 'acme',
  operator: 'Acme Ltd',
  regulation: 'the Example Minors Act',
  complaintContact: 'https://acme.example/contact',
  privacyUrl: 'https://acme.example/privacy',
  imprintUrl: 'https://acme.example/imprint',
  feedbackUrl: null,
  product: 'Acme Shop',
  variant: 'malicious_compliance',
  returnOrigin: 'https://shop.example.com',
};

const METHOD = { id: 'mock:pass', label: 'Test: pass', hint: 'always confirms' };

const ALL: PageName[] = [
  'blocking',
  'email',
  'code',
  'methods',
  'not_confirmed',
  'no_method',
  'busy',
  'waiting',
  'failed',
  'timeout',
  'invalid_link',
];

function view(page: PageName, ctx: Partial<PageContext> = {}, extra: Partial<PageView> = {}) {
  return renderPage({
    kind: 'page',
    page,
    ctx: { ...CTX, ...ctx },
    methods: [METHOD],
    fallback: [],
    method: METHOD,
    email: 'person@example.org',
    ...extra,
  } as PageView);
}

/** Every URL a page refers to, in src, href and action attributes. */
function urls(html: string): string[] {
  return [...html.matchAll(/\b(?:src|href|action)="([^"]*)"/g)].map((m) => m[1] as string);
}

describe('page rules (spec 7.1)', () => {
  for (const page of ALL) {
    test(`${page}: no service name, no inline script or style, only own resources`, () => {
      const html = view(page, { feedbackUrl: 'https://rules.example/feedback' });
      expect(html.toLowerCase()).not.toContain('herodes');
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
      expect(html).not.toMatch(/\sstyle=/);
      expect(html).not.toContain('<style');
      expect(html).not.toMatch(/\son[a-z]+=/);
      for (const u of urls(html)) {
        // Own paths, or the operator's configured links (contact, feedback, privacy, imprint).
        const own = u.startsWith('/') && !u.startsWith('//');
        const configured = [
          'https://acme.example/contact',
          'https://rules.example/feedback',
          'https://acme.example/privacy',
          'https://acme.example/imprint',
        ].includes(u);
        expect(own || configured).toBe(true);
      }
      expect(html).toContain(`<link rel="stylesheet" href="${ASSETS.stylesheet.path}"/>`);
    });

    test(`${page}: footer links privacy, imprint and (outside deletion) the deletion page`, () => {
      const html = view(page);
      expect(html).toContain('href="https://acme.example/privacy"');
      expect(html).toContain('href="https://acme.example/imprint"');
      expect(html).toContain('>Privacy</a>');
      const deletion = page.startsWith('delete');
      expect(html.includes('href="/t/acme/delete"')).toBe(!deletion);
      expect(view(page, { imprintUrl: null })).not.toContain('>Imprint</a>');
    });

    if (page !== 'invalid_link') {
      test(`${page}: has "Back to {product}", which ends the flow`, () => {
        const html = view(page);
        expect(html).toContain('action="/t/acme/f/back"');
        expect(html).toContain('Back to Acme Shop');
      });
    }
  }

  test('only the waiting page loads the script, and refreshes without it', () => {
    for (const page of ALL) {
      const html = view(page);
      const scripted = html.includes(`<script src="${ASSETS.script.path}"`);
      expect(scripted).toBe(page === 'waiting');
      expect(html.includes('http-equiv="refresh"')).toBe(page === 'waiting');
    }
    expect(view('waiting')).toContain('data-status="/t/acme/f/status"');
  });

  test('headers: the exact CSP, no referrer, no store, nosniff; HSTS behind https', () => {
    const h = pageHeaders('https://age.example.org');
    expect(h['content-security-policy']).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    // Pages of a running flow also allow the form redirects to the app's return URI.
    expect(
      pageHeaders('https://age.example.org', 'https://shop.example.com')['content-security-policy'],
    ).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self' https://shop.example.com; frame-ancestors 'none'; base-uri 'none'",
    );
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['cache-control']).toBe('no-store');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['strict-transport-security']).toContain('max-age=');
    expect(pageHeaders('http://127.0.0.1:8080')['strict-transport-security']).toBeUndefined();
  });
});

describe('hand-over to another origin (spec 7.1)', () => {
  test('a page that moves on by itself: meta refresh and a plain link, no form', () => {
    const url = 'https://provider.example/session/abc';
    const html = view('handover', {}, { handoverUrl: url } as Partial<PageView>);
    expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${url}"/>`);
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain('Taking you to Test: pass…');
    expect(html).toContain('Continue to Test: pass');
    expect(html).toContain('Back to Acme Shop');
    expect(html).not.toContain(`action="${url}"`);
  });
});

describe('copy (docs/copy.md)', () => {
  test('blocking page, malicious compliance: regulation, operator and product substituted', () => {
    const html = view('blocking');
    expect(html).toContain('Adults only. Not because of what&#x27;s here.');
    expect(html).toContain('There is nothing in Acme Shop that could harm anyone under 18.');
    expect(html).toContain('But under the Example Minors Act, offering a service to minors');
    expect(html).toContain('How this works: you go to Acme Ltd&#x27;s age check once.');
    expect(html).toContain('If you think that is absurd, so do we.');
    expect(html).not.toContain('Tell the people who made the rule.');
    const withFeedback = view('blocking', { feedbackUrl: 'https://rules.example/feedback' });
    expect(withFeedback).toContain('href="https://rules.example/feedback"');
    expect(withFeedback).toContain('Tell the people who made the rule.');
  });

  test('blocking page, restricted: its own text and the same footer', () => {
    const html = view('blocking', { variant: 'restricted' });
    expect(html).toContain('>Adults only.</h1>');
    expect(html).toContain(
      'Acme Shop contains content or features that are restricted to adults. Under the Example Minors Act, we have to confirm your age before you continue.',
    );
    expect(html).not.toContain('absurd');
    expect(html).toContain('How this works: you go to Acme Ltd&#x27;s age check once.');
  });

  test('not-confirmed page: result, retry and the complaint sentence (spec 7.3)', () => {
    const html = view('not_confirmed');
    expect(html).toContain('We couldn&#x27;t confirm that you are 18 or older.');
    expect(html).toContain('You can try again in 24 hours.');
    expect(html).toContain('If you think this is wrong, contact Acme Ltd: <a class="');
    expect(html).toContain('href="https://acme.example/contact"');
    const mail = view('not_confirmed', { complaintContact: 'complaints@acme.example' });
    expect(mail).toContain('href="mailto:complaints@acme.example"');
  });

  test('no-method page: try tomorrow with the contact line (S8)', () => {
    const html = view('no_method');
    expect(html).toContain('We can&#x27;t check your age right now.');
    expect(html).toContain(
      'Please try again tomorrow. If this keeps happening, contact Acme Ltd: ',
    );
  });

  test('invalid link without a product points back to where the person came from', () => {
    expect(view('invalid_link', { product: null })).toContain(
      'Go back to where you came from and start again.',
    );
    expect(view('invalid_link')).toContain('Go back to Acme Shop and start again.');
  });

  test('methods page: a single method is a choice; fallback under its heading', () => {
    const single = view('methods');
    expect(single).toContain('How would you like to confirm your age?');
    expect(single).toContain('name="method" value="mock:pass"');
    expect(single).not.toContain('Other ways to confirm your age');
    const withFallback = view('methods', {}, {
      fallback: [{ id: 'mock:paid', label: 'Test: paid', hint: '' }],
    } as Partial<PageView>);
    expect(withFallback).toContain('Other ways to confirm your age');
    expect(withFallback).toContain('No EU age verification app or wallet?');
    expect(withFallback.indexOf('mock:pass')).toBeLessThan(withFallback.indexOf('mock:paid'));
  });
});

describe('served pages and assets', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.stop();
  });

  test('flow pages carry the headers of spec 7.1', async () => {
    const run = await startFlow(h, {});
    const pages = [
      run.start,
      await run.b.post('/t/acme/f/continue'),
      await run.b.post('/t/acme/f/email', { email: 'x@example.org' }),
      await browser(h).get('/t/acme/f'),
    ];
    for (const res of pages.slice(0, 3)) {
      expect(res.headers.get('content-security-policy')).toBe(csp('https://shop.example.com'));
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    }
    for (const res of pages) {
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await res.text()).toLowerCase()).not.toContain('herodes');
    }
    // Without a flow there is no return origin.
    expect(pages[3]?.headers.get('content-security-policy')).toBe(CSP);
  });

  test('the stylesheet and script are served under their hashed names', async () => {
    for (const asset of Object.values(ASSETS)) {
      const res = await h.fetch(`${ORIGIN}${asset.path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(asset.type);
      expect(res.headers.get('cache-control')).toContain('immutable');
      const body = await res.text();
      expect(body.length).toBeGreaterThan(100);
      expect(body.toLowerCase()).not.toContain('herodes');
    }
    expect((await h.fetch(`${ORIGIN}/assets/s-0000000000000000.css`)).status).toBe(404);
  });
});
