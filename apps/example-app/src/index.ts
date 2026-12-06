// SPDX-License-Identifier: MIT
//
// The example app: how a small service puts its sign-up and its existing
// accounts behind a DAC age check, with @herodes/dac-client and nothing else.
// Two gates (brief 3.2a), each registered as its own app with the service so
// each can show its own blocking page:
//
// - Sign-up (`signup` app): no account exists until the answer is
//   `confirmed`. The app knows the address but has not confirmed it, so it
//   sends `confirmEmail` and the service confirms it by code. Later lookups
//   use `email:<address>`.
// - Existing accounts (`existing` app): passkey-style accounts without an
//   address. At the next sign-in after the gate was turned on, the account goes
//   through the check once (after an optional grace period), vouched as
//   `account:<id>`.
//
// Everything lives in memory; a real app keeps accounts and sessions in its
// database and the answer jtis in shared storage (see the client README).

import {
  type BlockingVariant,
  createDacClient,
  type DacClient,
  type DacClientOptions,
  type GatePolicy,
  gateDecision,
  MemoryJtiStore,
  subjectFor,
} from '@herodes/dac-client';
import { Hono } from 'hono';

export interface ExampleAppKey {
  /** The app_id the service registered for this gate. */
  appId: string;
  privateJwk: DacClientOptions['privateJwk'];
  kid: string;
}

export interface ExampleOptions {
  /** Where this app is reachable, e.g. http://localhost:3000. Return URIs hang off it. */
  publicUrl: string;
  /** The tenant's issuer, e.g. https://age.example.org/t/acme. */
  issuer: string;
  signup: ExampleAppKey;
  existing: ExampleAppKey;
  /** Days an existing account may be used before its check; default 0. */
  graceDays?: number;
  /** Forces a blocking page per gate; default: what the service configured for the app. */
  blockingVariant?: { signup?: BlockingVariant; existing?: BlockingVariant };
  fetch?: typeof fetch;
  /** NumericDate seconds; defaults to the system clock. */
  now?: () => number;
}

type Gate = 'signup' | 'existing';

interface Account {
  id: string;
  /** Sign-up accounts: the address the service confirmed. */
  email?: string;
  /** Existing accounts: the name the person signs in with. */
  username?: string;
  /** When the app recorded a `confirmed` answer. */
  confirmedAt: number | null;
  /** When the gate was turned on for this account (its grace period starts). */
  gateStartedAt: number | null;
}

interface Session {
  accountId?: string;
  /** A flow in progress: what `redeem` must compare the answer with. */
  dac?: { gate: Gate; requestJti: string; state: string; email?: string; accountId?: string };
  /** The last lookup, shown once on the account page. */
  lookup?: 'confirmed' | 'not_confirmed' | 'failed';
}

export const RETURN_PATHS: Record<Gate, string> = {
  signup: '/signup/return',
  existing: '/signin/return',
};

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Example app</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:2rem auto;padding:0 1rem}
form{margin:1rem 0}input{font:inherit;padding:.3rem}button{font:inherit;padding:.3rem .8rem}
.note{color:#555;font-size:.9rem}</style></head>
<body><h1>${esc(title)}</h1>${body}<p class="note"><a href="/">Example app</a></p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}

const redirect = (location: string, cookie?: string) =>
  new Response(null, {
    status: 303,
    headers: { location, ...(cookie ? { 'set-cookie': cookie } : {}) },
  });

const randomId = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString('base64url');

/** Builds the example app. Returns a Hono app; serve it with `Bun.serve({ fetch: app.fetch })`. */
export function createExampleApp(o: ExampleOptions): Hono {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const policy: GatePolicy = { mode: 'existing', graceDays: o.graceDays ?? 0 };
  const client = (k: ExampleAppKey): DacClient =>
    createDacClient({
      issuer: o.issuer,
      appId: k.appId,
      privateJwk: k.privateJwk,
      kid: k.kid,
      jtiStore: new MemoryJtiStore({ now }),
      fetch: o.fetch,
      now,
    });
  const dac: Record<Gate, DacClient> = { signup: client(o.signup), existing: client(o.existing) };
  const accounts = new Map<string, Account>();
  const sessions = new Map<string, Session>();
  const secure = new URL(o.publicUrl).protocol === 'https:';

  const sessionOf = (
    cookieHeader: string | undefined,
  ): { id: string; s: Session; set?: string } => {
    const id = /(?:^|;\s*)sid=([A-Za-z0-9_-]{24})(?:;|$)/.exec(cookieHeader ?? '')?.[1];
    const existing = id ? sessions.get(id) : undefined;
    if (id && existing) return { id, s: existing };
    const fresh = randomId();
    const s: Session = {};
    sessions.set(fresh, s);
    // Lax: the browser comes back from the age check service with a top-level GET.
    const set = `sid=${fresh}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
    return { id: fresh, s, set };
  };

  /** Signs the browser in under a new session id, so a planted one never carries an account. */
  const signIn = (oldId: string, accountId: string): string => {
    sessions.delete(oldId);
    const fresh = randomId();
    sessions.set(fresh, { accountId });
    return `sid=${fresh}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  };

  const subjectOf = (a: Account) =>
    a.email !== undefined ? subjectFor.email(a.email) : subjectFor.account(a.id);

  /** Starts a check and sends the browser to the service. */
  const startCheck = async (
    gate: Gate,
    s: Session,
    params: { confirmEmail?: string; subject?: string },
    extra: { email?: string; accountId?: string },
    cookie?: string,
  ) => {
    const state = randomId();
    try {
      const { redirectUrl, requestJti } = await dac[gate].startFlow({
        returnUri: `${o.publicUrl}${RETURN_PATHS[gate]}`,
        state,
        ...params,
        ...(o.blockingVariant?.[gate] ? { blockingVariant: o.blockingVariant[gate] } : {}),
      });
      s.dac = { gate, requestJti, state, ...extra };
      return redirect(redirectUrl, cookie);
    } catch {
      return page('The age check is unavailable', '<p>Please try again later.</p>', 503);
    }
  };

  const app = new Hono();
  // A form's redirect counts for form-action too: the sign-up and sign-in forms
  // end at the age check service.
  const csp = `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self' ${new URL(o.issuer).origin}`;
  const ownOrigin = new URL(o.publicUrl).origin;
  app.use(async (c, next) => {
    // Every form posts from this app's own pages: refuse cross-site posts (login CSRF).
    if (c.req.method === 'POST') {
      const site = c.req.header('sec-fetch-site');
      const origin = c.req.header('origin');
      // Sec-Fetch-Site first: with Referrer-Policy no-referrer, Origin is "null".
      if (site ? site !== 'same-origin' : origin !== undefined && origin !== ownOrigin) {
        return page('Not allowed', '<p>This form only works from this site.</p>', 403);
      }
    }
    await next();
    if (c.res.headers.get('content-type')?.startsWith('text/html')) {
      c.res.headers.set('content-security-policy', csp);
    }
  });

  app.get('/', (c) => {
    const { s, set } = sessionOf(c.req.header('cookie'));
    const signedIn = s.accountId ? accounts.get(s.accountId) : undefined;
    const res = page(
      'Example app',
      `${signedIn ? '<p><a href="/account">Your account</a></p>' : ''}
<h2>Sign up</h2>
<p>New accounts are for adults only. We ask the age check service before we create one.</p>
<form method="post" action="/signup"><label>Email address <input name="email" type="email" required></label> <button>Sign up</button></form>
<h2>Sign in to an existing account</h2>
<p>Accounts made before the age check go through it once at their next sign-in.</p>
<form method="post" action="/signin"><label>Username <input name="username" required pattern="[a-z0-9-]{3,32}"></label> <button>Sign in</button></form>`,
    );
    if (set) res.headers.set('set-cookie', set);
    return res;
  });

  // ---- Gate 1: at sign-up ------------------------------------------------

  app.post('/signup', async (c) => {
    const { s, set } = sessionOf(c.req.header('cookie'));
    const form = await c.req.formData();
    const email = String(form.get('email') ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) {
      return page('Sign up', '<p>That is not an email address.</p>', 400);
    }
    // Not confirmed by this app: the service confirms it by code.
    return startCheck('signup', s, { confirmEmail: email }, { email }, set);
  });

  // ---- Gate 2: existing accounts ----------------------------------------

  app.post('/signin', async (c) => {
    const { id, s, set } = sessionOf(c.req.header('cookie'));
    const form = await c.req.formData();
    const username = String(form.get('username') ?? '');
    if (!/^[a-z0-9-]{3,32}$/.test(username)) {
      return page('Sign in', '<p>That is not a username.</p>', 400);
    }
    // A demo stand-in for a passkey sign-in: an unknown name is an account
    // that predates the gate; the gate starts for it now.
    let account = [...accounts.values()].find((a) => a.username === username);
    if (!account) {
      account = { id: randomId(), username, confirmedAt: null, gateStartedAt: now() };
      accounts.set(account.id, account);
    }
    if (gateDecision(account, policy, now()) === 'allow') {
      return redirect('/account', signIn(id, account.id));
    }
    return startCheck(
      'existing',
      s,
      { subject: subjectFor.account(account.id) },
      { accountId: account.id },
      set,
    );
  });

  // ---- The way back from the service ------------------------------------

  for (const gate of ['signup', 'existing'] as const) {
    app.get(RETURN_PATHS[gate], async (c) => {
      const { id, s } = sessionOf(c.req.header('cookie'));
      const flow = s.dac;
      delete s.dac;
      const code = c.req.query('code') ?? '';
      if (!flow || flow.gate !== gate) {
        return page(
          'Nothing to finish',
          '<p>Start again from <a href="/">the start page</a>.</p>',
          400,
        );
      }
      let result: 'confirmed' | 'not_confirmed';
      try {
        result = await dac[gate].redeem(code, flow);
      } catch {
        // Anything the client cannot trust counts as not confirmed.
        result = 'not_confirmed';
      }
      if (result !== 'confirmed') {
        return page(
          'Age check: not confirmed',
          gate === 'signup'
            ? '<p>We did not create an account.</p>'
            : '<p>You cannot use this account until the age check confirms you are 18 or older.</p>',
        );
      }
      let account: Account | undefined;
      if (gate === 'signup') {
        account = { id: randomId(), email: flow.email, confirmedAt: now(), gateStartedAt: null };
        accounts.set(account.id, account);
      } else {
        account = flow.accountId ? accounts.get(flow.accountId) : undefined;
        if (account) account.confirmedAt = now();
      }
      if (!account) return page('Nothing to finish', '<p>The account is gone.</p>', 400);
      const res = page(
        'Age check: confirmed',
        `<p>${gate === 'signup' ? 'Your account is ready.' : 'Welcome back.'}</p><p><a href="/account">Your account</a></p>`,
      );
      res.headers.set('set-cookie', signIn(id, account.id));
      return res;
    });
  }

  // ---- The account, and a lookup at any time ----------------------------

  app.get('/account', (c) => {
    const { s } = sessionOf(c.req.header('cookie'));
    const account = s.accountId ? accounts.get(s.accountId) : undefined;
    if (!account) return redirect('/');
    const last = s.lookup;
    delete s.lookup;
    return page(
      'Your account',
      `<p>Signed in as <strong>${esc(account.email ?? account.username ?? '')}</strong>.</p>
<p>Age check: ${account.confirmedAt !== null ? 'confirmed' : 'not yet'}.</p>
${last ? `<p id="lookup">Lookup: ${last}</p>` : ''}
<form method="post" action="/account/lookup"><button>Ask the age check service again</button></form>`,
    );
  });

  app.post('/account/lookup', async (c) => {
    const { s } = sessionOf(c.req.header('cookie'));
    const account = s.accountId ? accounts.get(s.accountId) : undefined;
    if (!account) return redirect('/');
    const gate: Gate = account.email !== undefined ? 'signup' : 'existing';
    try {
      s.lookup = await dac[gate].lookup(subjectOf(account));
    } catch {
      s.lookup = 'failed';
    }
    return redirect('/account');
  });

  return app;
}
