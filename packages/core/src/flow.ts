// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The browser flow, spec 3.1 to 3.3. Framework-free: every operation takes a
// tenant and the flow secret from the cookie and returns a view (a page to
// render or a redirect). Flow state lives in Redis sealed under the flow
// secret; driver outcomes are deposited apart from it and join the flow when
// the browser returns or reloads (spec 3.3).
//
// Every end goes through `finish`: one code, one 303 to `return_uri?code=`
// (M1). `confirmed` redirects at once; every `not_confirmed` end first shows a
// page and returns only when the person follows its "Back to {product}".

import {
  type DerivedKeys,
  flowHandle,
  needsRefresh,
  type RecordContent,
  recordExpiry,
  referenceHandle,
  sealRecord,
  toBase64Url,
} from '@herodes/formats';
import type { Redis } from 'ioredis';
import { type DacResult, signAnswer } from './answers.js';
import { type Clock, seconds } from './clock.js';
import { issueCode } from './codes.js';
import type { CostCap } from './costcap.js';
import type { FlowHandle, MethodDescriptor } from './driver-api.js';
import {
  addressOf,
  codeMail,
  EMAIL_CODE_ATTEMPTS,
  EMAIL_CODE_SECONDS,
  EMAIL_SENDS_PER_FLOW,
  emailSubject,
  type Mailer,
  newEmailCode,
  sameCode,
  typedCode,
} from './email.js';
import { Busy } from './errors.js';
import { type BlockingVariant, consumeRequest } from './par.js';
import { codeAllowed, type RateLimiter } from './ratelimit.js';
import { getSealed, newSecret, putSealed, sealedKey, secretFrom } from './sealed.js';
import type { StatEvent, Stats } from './stats.js';
import { confirmationCounts, readRecord, type SubjectKeys } from './subject.js';
import type { AppRuntime, Tenant } from './tenant.js';

/** Absolute lifetime of a flow and its idle limit (spec 3.3). */
export const FLOW_LIFETIME_SECONDS = 30 * 60;
export const FLOW_IDLE_SECONDS = 15 * 60;
/** A timed-out flow stays readable this much longer, so its page can still send the person back (DAC 6). */
export const FLOW_GRACE_SECONDS = 30 * 60;
const DAY = 86_400;
/** Paid sessions one flow may start ("Try again" included), spec 5.4. */
const PAID_PER_FLOW = 2;

export type Step =
  | 'blocking'
  | 'email'
  | 'code'
  | 'methods'
  | 'blocked'
  | 'handover'
  | 'failed'
  | 'not_adult'
  | 'no_method';

/** Flow state (spec 3.3). Holds no evidence. */
export interface FlowState {
  v: 1;
  app: string;
  jti: string;
  state: string;
  returnUri: string;
  profile: string;
  variant: BlockingVariant;
  subject?: string;
  confirmEmail?: string;
  /** The `email:` subject a code was sent to, and that code (spec 5.2). */
  email?: string;
  ecode?: string;
  eexp?: number;
  /** Names the current code's attempt counter in Redis. */
  eid?: string;
  step: Step;
  method?: string;
  ref?: string;
  /** A wallet hand-over's links (spec 6.4): same-device link and cross-device QR content. */
  wsd?: string;
  wcd?: string;
  /** Derived keys once the identifier is authenticated, base64url (spec 4.2). */
  lid?: string;
  ck?: string;
  /** Paid methods blocked until (spec 5.3), from the record. */
  pu?: number;
  /** Paid sessions this flow started, and whether a paid-session limit was hit (spec 5.4). */
  pn?: number;
  pq?: true;
  started: number;
  touched: number;
}

export type PageName =
  | 'handover'
  | 'wallet'
  | 'blocking'
  | 'email'
  | 'code'
  | 'methods'
  | 'not_confirmed'
  | 'no_method'
  | 'busy'
  | 'waiting'
  | 'failed'
  | 'timeout'
  | 'invalid_link'
  | 'slow_down'
  | 'delete_email'
  | 'delete_code'
  | 'deleted';

/** Why the email or code page is shown again. */
export type EmailNotice =
  | 'invalid_address'
  | 'send_failed'
  | 'too_many_codes'
  | 'wrong_code'
  | 'expired_code'
  | 'exhausted'
  | 'codes_used_up'
  | 'delete_codes_used_up'
  | 'rate_limited';

export interface MethodChoice {
  id: string;
  label: string;
  hint: string;
}

/** Everything a page may show. No identifier, state or code. */
export interface PageContext {
  tenant: string;
  operator: string;
  regulation: string;
  complaintContact: string;
  /** Linked from the footer of every page (GDPR Art. 13). */
  privacyUrl: string;
  imprintUrl: string | null;
  feedbackUrl: string | null;
  product: string | null;
  variant: BlockingVariant;
  /**
   * The origin of the flow's return URI. Pages of a running flow allow it in
   * their CSP `form-action`, because browsers check a form's redirects against
   * it and every exit after a button is a 303 there (spec 7.1).
   */
  returnOrigin: string | null;
}

export type FlowView =
  | {
      kind: 'page';
      page: PageName;
      ctx: PageContext;
      methods?: MethodChoice[];
      fallback?: MethodChoice[];
      method?: MethodChoice;
      /** The address on the email and code pages: typed by the person or named by the app. */
      email?: string;
      /** The address comes from the app (`confirm_email`) and cannot be changed. */
      fixedEmail?: boolean;
      notice?: EmailNotice;
      /** The proof source's URL, on the hand-over page. */
      handoverUrl?: string;
      /** The wallet page's links: "Open wallet" and the QR code's content. */
      wallet?: { sameDevice: string; crossDevice: string };
      /** Set a fresh flow cookie with this value. */
      setCookie?: string;
      clearCookie?: boolean;
    }
  | { kind: 'redirect'; location: string; clearCookie?: boolean };

export interface FlowDeps {
  redis: Redis;
  clock: Clock;
  derive(tenant: Tenant, app: string, subject: string): Promise<SubjectKeys>;
  /** The tenant's mailer (spec 5.2). */
  mailer(tenant: Tenant): Mailer;
  limiter: RateLimiter;
  costs: CostCap;
  stats: Stats;
  /** Told when a statistics write fails; the server logs the class only. */
  onStatsError?: (err: unknown) => void;
}

/** The flow ended (or vanished) while this request was working on it. */
class FlowGone extends Error {
  override name = 'FlowGone';
}

function isLoopbackHttp(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

interface Loaded {
  secret: Uint8Array;
  flow: FlowState;
  app: AppRuntime;
}

/** A wallet link for the QR code: `<scheme>://…`, printable ASCII, never a script or data scheme. */
function isWalletLink(link: unknown): link is string {
  // 1024 each: both links live in the flow state, which has a fixed size (spec 3.3).
  if (typeof link !== 'string' || link.length > 1024) return false;
  const m = /^([a-z][a-z0-9+.-]{0,31}):\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.exec(link);
  if (!m) return false;
  return !['javascript', 'data', 'vbscript', 'file', 'blob', 'http', 'https'].includes(
    m[1] as string,
  );
}

function originOf(uri: string | undefined): string | null {
  if (!uri) return null;
  try {
    return new URL(uri).origin;
  } catch {
    return null;
  }
}

/** What a page may show about its tenant and, in a flow, its app. */
export function pageContext(
  tenant: Tenant,
  app: AppRuntime | null,
  variant: BlockingVariant,
  returnUri?: string,
): PageContext {
  const c = tenant.config;
  return {
    tenant: tenant.id,
    operator: c.operator,
    regulation: c.regulation,
    complaintContact: c.complaintContact,
    privacyUrl: c.privacyUrl,
    imprintUrl: c.imprintUrl,
    feedbackUrl: c.feedbackUrl,
    product: app?.config.product ?? null,
    variant,
    returnOrigin: originOf(returnUri),
  };
}

function choice(tenant: Tenant, id: string): MethodChoice {
  const m = tenant.methods.get(id) as MethodDescriptor;
  return { id, label: m.label, hint: m.hint };
}

function returnWithCode(returnUri: string, code: string): string {
  return `${returnUri}${returnUri.includes('?') ? '&' : '?'}code=${code}`;
}

export class FlowEngine {
  constructor(private readonly deps: FlowDeps) {}

  private now(): number {
    return seconds(this.deps.clock);
  }

  /** Statistics are best effort: a failed count never breaks a flow (5.6). */
  private async count(tenant: Tenant, app: string, event: StatEvent): Promise<void> {
    try {
      await this.deps.stats.count(tenant.id, app, event, this.now());
    } catch (e) {
      this.deps.onStatsError?.(e);
    }
  }

  /**
   * Counts an event at most once per flow, also under a double submit: an
   * atomic marker in Redis, named by the flow handle, decides who counts.
   */
  private async countOnce(tenant: Tenant, l: Loaded, event: StatEvent): Promise<void> {
    const key = `${tenant.prefix}st:${flowHandle(l.secret)}:${event}`;
    const ttl = (FLOW_LIFETIME_SECONDS + FLOW_GRACE_SECONDS) * 1000;
    if ((await this.deps.redis.set(key, '1', 'PX', ttl, 'NX')) === 'OK') {
      await this.count(tenant, l.app.id, event);
    }
  }

  /**
   * The expired-link page. It clears the flow cookie, except for a stale
   * `start` link: that one must not end a flow running in another tab.
   */
  private invalid(tenant: Tenant, clearCookie = true): FlowView {
    return {
      kind: 'page',
      page: 'invalid_link',
      ctx: pageContext(tenant, null, 'restricted'),
      ...(clearCookie ? { clearCookie: true } : {}),
    };
  }

  private page(tenant: Tenant, l: Loaded, page: PageName, extra: Partial<FlowView> = {}): FlowView {
    return {
      kind: 'page',
      page,
      ctx: pageContext(tenant, l.app, l.flow.variant, l.flow.returnUri),
      ...extra,
    } as FlowView;
  }

  private outcomeKey(tenant: Tenant, secret: Uint8Array): string {
    return `${tenant.prefix}out:${flowHandle(secret)}`;
  }

  private referenceKey(tenant: Tenant, driver: string, reference: string): string {
    return `${tenant.prefix}ref:${referenceHandle(tenant.redisKey, driver, reference)}`;
  }

  /**
   * Writes the flow back, but only while it still exists: a request that loaded
   * the flow before another one finished it must not bring it back, or the
   * flow could issue a second code. Throws FlowGone when the flow has ended.
   */
  private async save(tenant: Tenant, l: Loaded, create = false): Promise<void> {
    l.flow.touched = this.now();
    const ttl = l.flow.started + FLOW_LIFETIME_SECONDS + FLOW_GRACE_SECONDS - this.now();
    const ok = await putSealed(
      this.deps.redis,
      tenant,
      'flow',
      l.secret,
      l.flow,
      ttl * 1000,
      create ? 'NX' : 'XX',
    );
    if (!ok) throw new FlowGone();
  }

  /** Runs one browser operation; a flow that ended under it shows the expired-link page. */
  private async guard(tenant: Tenant, op: () => Promise<FlowView>): Promise<FlowView> {
    try {
      return await op();
    } catch (e) {
      if (e instanceof FlowGone) return this.invalid(tenant);
      throw e;
    }
  }

  private async load(tenant: Tenant, cookie: string | null): Promise<Loaded | null> {
    if (!cookie) return null;
    const secret = secretFrom(cookie);
    if (!secret) return null;
    const flow = await getSealed<FlowState>(this.deps.redis, tenant, 'flow', secret);
    if (flow?.v !== 1) return null;
    const app = tenant.apps.get(flow.app);
    if (!app) return null;
    return { secret, flow, app };
  }

  private timedOut(flow: FlowState): boolean {
    const now = this.now();
    return now >= flow.started + FLOW_LIFETIME_SECONDS || now >= flow.touched + FLOW_IDLE_SECONDS;
  }

  /** `start` (DAC 5.2): consumes the request_uri and shows the blocking page. */
  async start(tenant: Tenant, requestUri: string): Promise<FlowView> {
    const req = await consumeRequest(this.deps.redis, tenant, requestUri, this.now());
    const app = req ? tenant.apps.get(req.app) : undefined;
    if (!req || !app) return this.invalid(tenant, false);
    const { secret, text } = newSecret();
    const now = this.now();
    const flow: FlowState = {
      v: 1,
      app: req.app,
      jti: req.jti,
      state: req.state,
      returnUri: req.returnUri,
      profile: req.profile,
      variant: req.variant,
      ...(req.subject !== undefined ? { subject: req.subject } : {}),
      ...(req.confirmEmail !== undefined ? { confirmEmail: req.confirmEmail } : {}),
      step: 'blocking',
      started: now,
      touched: now,
    };
    const l = { secret, flow, app };
    await this.save(tenant, l, true);
    await this.count(tenant, app.id, 'flow_started');
    return this.page(tenant, l, 'blocking', { setCookie: text });
  }

  /** The page of the current step. During a hand-over, this is where a deposited outcome joins the flow. */
  async show(tenant: Tenant, cookie: string | null): Promise<FlowView> {
    return this.guard(tenant, async () => {
      const l = await this.load(tenant, cookie);
      if (!l) return this.invalid(tenant);
      if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
      return this.render(tenant, l);
    });
  }

  private async render(tenant: Tenant, l: Loaded): Promise<FlowView> {
    switch (l.flow.step) {
      case 'blocking':
        return this.page(tenant, l, 'blocking');
      case 'email':
        return this.emailPage(tenant, l);
      case 'code':
        return this.codePage(tenant, l);
      case 'methods':
        return this.methodsPage(tenant, l);
      case 'blocked':
      case 'not_adult':
        return this.page(tenant, l, 'not_confirmed');
      case 'no_method':
        return this.page(tenant, l, 'no_method');
      case 'failed':
        return this.page(tenant, l, 'failed', {
          ...(l.flow.method ? { method: choice(tenant, l.flow.method) } : {}),
        });
      case 'handover':
        return this.collect(tenant, l);
    }
  }

  /**
   * The methods the person may pick now (spec 3.1 step 6): the profile's,
   * minus paid methods while their driver's cost cap is reached (5.4) or the
   * person's paid block runs (5.3). `capped` says the cap took any away.
   */
  private async offered(
    tenant: Tenant,
    l: Loaded,
  ): Promise<{ main: string[]; fallback: string[]; capped: boolean }> {
    const profile = l.app.config.profiles[l.flow.profile];
    if (!profile) return { main: [], fallback: [], capped: false };
    const now = this.now();
    const paidBlocked =
      (l.flow.pu !== undefined && l.flow.pu > now) ||
      l.flow.pq === true ||
      (l.flow.pn ?? 0) >= PAID_PER_FLOW;
    const all = [...profile.methods, ...(profile.fallback ?? [])];
    const paidDrivers = new Set(
      all.filter((id) => tenant.methods.get(id)?.paid).map((id) => id.slice(0, id.indexOf(':'))),
    );
    const reached = new Set<string>();
    for (const d of paidDrivers) {
      if (await this.deps.costs.reached(tenant, d, now)) reached.add(d);
    }
    let capped = false;
    const usable = (id: string) => {
      if (!tenant.methods.get(id)?.paid) return true;
      if (paidBlocked) return false;
      if (reached.has(id.slice(0, id.indexOf(':')))) {
        capped = true;
        return false;
      }
      return true;
    };
    const main = profile.methods.filter(usable);
    const fallback = (profile.fallback ?? []).filter(usable);
    return { main, fallback, capped };
  }

  /**
   * Counts a paid session against the per-flow, per-client and per-identifier
   * limits (spec 5.4) and says whether it may start. The identifier is the
   * flow's derived lookup id, so Redis sees it only under the limiter's key.
   */
  private async paidAllowed(tenant: Tenant, l: Loaded, client: string): Promise<boolean> {
    if ((l.flow.pn ?? 0) >= PAID_PER_FLOW) return false;
    const now = this.now();
    const limiter = this.deps.limiter;
    if (!(await limiter.hit(tenant, { kind: 'paid_client', value: client }, now))) return false;
    if (l.flow.lid) {
      const ok = await limiter.hit(tenant, { kind: 'paid_identifier', value: l.flow.lid }, now);
      if (!ok) return false;
    }
    l.flow.pn = (l.flow.pn ?? 0) + 1;
    return true;
  }

  /** `entering`: the flow just reached the method choice, so a reached cap is counted once (5.6). */
  private async methodsPage(tenant: Tenant, l: Loaded, entering = false): Promise<FlowView> {
    const { main, fallback, capped } = await this.offered(tenant, l);
    if (entering && capped) await this.countOnce(tenant, l, 'cap_reached');
    if (main.length + fallback.length === 0) {
      // S8: nobody is locked out silently.
      if (l.flow.step !== 'no_method') {
        l.flow.step = 'no_method';
        await this.save(tenant, l);
        await this.countOnce(tenant, l, 'no_method');
      }
      return this.page(tenant, l, 'no_method');
    }
    return this.page(tenant, l, 'methods', {
      methods: main.map((id) => choice(tenant, id)),
      fallback: fallback.map((id) => choice(tenant, id)),
    });
  }

  /** "Confirm my age" on the blocking page (spec 3.1 steps 3 to 6). */
  proceed(tenant: Tenant, cookie: string | null): Promise<FlowView> {
    return this.guard(tenant, () => this.proceedIn(tenant, cookie));
  }

  private async proceedIn(tenant: Tenant, cookie: string | null): Promise<FlowView> {
    const l = await this.load(tenant, cookie);
    if (!l) return this.invalid(tenant);
    if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
    if (l.flow.step !== 'blocking') return this.render(tenant, l);
    if (l.flow.subject === undefined) {
      // Email confirmation by code (spec 3.1 step 3).
      l.flow.step = 'email';
      await this.save(tenant, l);
      return this.emailPage(tenant, l);
    }
    return this.afterIdentifier(tenant, l, l.flow.subject);
  }

  private emailPage(tenant: Tenant, l: Loaded, notice?: EmailNotice): FlowView {
    const fixed = l.flow.confirmEmail !== undefined ? emailSubject(l.flow.confirmEmail) : null;
    return this.page(tenant, l, 'email', {
      fixedEmail: fixed !== null,
      ...(fixed ? { email: addressOf(fixed) } : {}),
      ...(notice ? { notice } : {}),
    });
  }

  private codePage(tenant: Tenant, l: Loaded, notice?: EmailNotice): FlowView {
    return this.page(tenant, l, 'code', {
      fixedEmail: l.flow.confirmEmail !== undefined,
      ...(l.flow.email ? { email: addressOf(l.flow.email) } : {}),
      ...(notice ? { notice } : {}),
    });
  }

  /** Wrong guesses at one code: counted in Redis, so parallel guesses share the budget. */
  private attemptsKey(tenant: Tenant, secret: Uint8Array, eid: string): string {
    return `${tenant.prefix}ea:${flowHandle(secret)}:${eid}`;
  }

  /** Codes a flow has sent: counted in Redis, so parallel sends share the limit. */
  private sendsKey(tenant: Tenant, secret: Uint8Array): string {
    return `${tenant.prefix}es:${flowHandle(secret)}`;
  }

  /**
   * "Send code" and "Send again" (spec 5.2). With `confirm_email` the app's
   * address is used and anything typed is ignored; "Send again" reuses the
   * address the last code went to.
   */
  sendCode(
    tenant: Tenant,
    cookie: string | null,
    typed: string | null,
    client: string,
  ): Promise<FlowView> {
    return this.guard(tenant, async () => {
      const l = await this.load(tenant, cookie);
      if (!l) return this.invalid(tenant);
      if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
      const { flow } = l;
      if (flow.step !== 'email' && flow.step !== 'code') return this.render(tenant, l);
      const subject =
        flow.confirmEmail !== undefined
          ? emailSubject(flow.confirmEmail)
          : flow.step === 'code'
            ? (flow.email ?? null)
            : emailSubject(typed);
      if (!subject) {
        return flow.step === 'code'
          ? this.codePage(tenant, l, 'invalid_address')
          : this.emailPage(tenant, l, 'invalid_address');
      }
      const sendsKey = this.sendsKey(tenant, l.secret);
      // Counted before sending: a failed send still used one of the flow's codes.
      const sends = await this.deps.redis.incr(sendsKey);
      if (sends === 1) {
        await this.deps.redis.pexpire(
          sendsKey,
          (FLOW_LIFETIME_SECONDS + FLOW_GRACE_SECONDS) * 1000,
        );
      }
      if (sends > EMAIL_SENDS_PER_FLOW) {
        const notice: EmailNotice = flow.ecode ? 'too_many_codes' : 'codes_used_up';
        return flow.step === 'code'
          ? this.codePage(tenant, l, notice)
          : this.emailPage(tenant, l, notice);
      }
      // Spec 5.1: per client address and per address, across every flow and the deletion page.
      if (!(await codeAllowed(this.deps.limiter, tenant, subject, client, this.now()))) {
        // Refused by the limit, not sent: it does not use up one of the flow's codes.
        await this.deps.redis.decr(sendsKey);
        return flow.step === 'code'
          ? this.codePage(tenant, l, 'rate_limited')
          : this.emailPage(tenant, l, 'rate_limited');
      }
      const code = newEmailCode();
      const mail = codeMail(l.app.config.product, tenant.config.operator, code);
      try {
        await this.deps.mailer(tenant).send(addressOf(subject), mail.subject, mail.text);
      } catch {
        return flow.step === 'code'
          ? this.codePage(tenant, l, 'send_failed')
          : this.emailPage(tenant, l, 'send_failed');
      }
      // The send took a while: write onto the flow as it is now, not as it was loaded.
      const now = await this.load(tenant, cookie);
      if (!now) return this.invalid(tenant);
      if (now.flow.step !== 'email' && now.flow.step !== 'code') return this.render(tenant, now);
      // The new code replaces the old one, with its own attempt counter.
      now.flow.email = subject;
      now.flow.ecode = code;
      now.flow.eexp = this.now() + EMAIL_CODE_SECONDS;
      now.flow.eid = toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
      now.flow.step = 'code';
      await this.save(tenant, now);
      return this.codePage(tenant, now);
    });
  }

  /** "Use another address" on the code page; not offered for `confirm_email`. */
  changeAddress(tenant: Tenant, cookie: string | null): Promise<FlowView> {
    return this.guard(tenant, async () => {
      const l = await this.load(tenant, cookie);
      if (!l) return this.invalid(tenant);
      if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
      if (l.flow.step === 'code' && l.flow.confirmEmail === undefined) {
        delete l.flow.email;
        delete l.flow.ecode;
        delete l.flow.eexp;
        l.flow.step = 'email';
        await this.save(tenant, l);
      }
      return this.render(tenant, l);
    });
  }

  /** "Confirm" on the code page: the address is authenticated once the code matches. */
  checkCode(tenant: Tenant, cookie: string | null, typed: string | null): Promise<FlowView> {
    return this.guard(tenant, async () => {
      const l = await this.load(tenant, cookie);
      if (!l) return this.invalid(tenant);
      if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
      const { flow } = l;
      if (flow.step !== 'code') return this.render(tenant, l);
      if (!flow.ecode || !flow.email || flow.eexp === undefined || !flow.eid) {
        return this.codePage(tenant, l, 'exhausted');
      }
      if (flow.eexp <= this.now()) return this.codePage(tenant, l, 'expired_code');
      // Counted atomically before comparing, so parallel guesses share one budget.
      const key = this.attemptsKey(tenant, l.secret, flow.eid);
      const attempts = await this.deps.redis.incr(key);
      if (attempts === 1) await this.deps.redis.pexpire(key, EMAIL_CODE_SECONDS * 1000);
      if (attempts > EMAIL_CODE_ATTEMPTS) {
        delete flow.ecode;
        delete flow.eexp;
        await this.save(tenant, l);
        return this.codePage(tenant, l, 'exhausted');
      }
      const code = typedCode(typed);
      if (!code || !sameCode(flow.ecode, code)) {
        if (attempts === EMAIL_CODE_ATTEMPTS) {
          delete flow.ecode;
          delete flow.eexp;
          await this.save(tenant, l);
          return this.codePage(tenant, l, 'exhausted');
        }
        return this.codePage(tenant, l, 'wrong_code');
      }
      const subject = flow.email;
      delete flow.ecode;
      delete flow.eexp;
      await this.deps.redis.del(key);
      return this.afterIdentifier(tenant, l, subject);
    });
  }

  /**
   * For the waiting page's script: whether the page would show something else
   * now. Never applies an outcome; reading the flow page does that.
   */
  async status(tenant: Tenant, cookie: string | null): Promise<{ done: boolean }> {
    const l = await this.load(tenant, cookie);
    if (!l) return { done: true };
    if (l.flow.step !== 'handover' || this.timedOut(l.flow)) return { done: true };
    const deposited = await this.deps.redis.exists(this.outcomeKey(tenant, l.secret));
    return { done: deposited === 1 };
  }

  /**
   * For a driver callback (DriverContext.attemptOf): the reference of the
   * attempt the flow behind `cookie` is waiting on with `driver`, or null.
   */
  async attemptOf(tenant: Tenant, driver: string, cookie: string | null): Promise<string | null> {
    const l = await this.load(tenant, cookie);
    if (!l) return null;
    if (l.flow.step !== 'handover' || this.timedOut(l.flow)) return null;
    if (!l.flow.ref || !l.flow.method?.startsWith(`${driver}:`)) return null;
    return l.flow.ref;
  }

  /** Step 4 and 5: derive (M5), read the record, and decide. */
  private async afterIdentifier(tenant: Tenant, l: Loaded, subject: string): Promise<FlowView> {
    let keys: SubjectKeys;
    try {
      keys = await this.deps.derive(tenant, l.app.id, subject);
    } catch (e) {
      if (e instanceof Busy) return this.page(tenant, l, 'busy');
      throw e;
    }
    l.flow.lid = toBase64Url(keys.lookupId);
    l.flow.ck = toBase64Url(keys.contentKey);
    const now = this.now();
    const record = await readRecord(tenant, keys, now);
    const profile = l.app.config.profiles[l.flow.profile];
    if (
      record?.content.k === 'c' &&
      l.app.config.rememberConfirmations &&
      confirmationCounts(profile, record.content)
    ) {
      const r = tenant.config.reverifyDays;
      const due = r !== null && record.content.at + r * DAY <= now;
      if (!due) {
        await this.refresh(tenant, keys, record.content, record.x, now);
        return this.finish(tenant, l, 'confirmed');
      }
    }
    if (record?.content.k === 'b') {
      if (record.content.pu !== undefined) l.flow.pu = record.content.pu;
      if (record.content.u > now) {
        l.flow.step = 'blocked';
        await this.save(tenant, l);
        return this.page(tenant, l, 'not_confirmed');
      }
    }
    l.flow.step = 'methods';
    await this.save(tenant, l);
    return this.methodsPage(tenant, l, true);
  }

  /** The inactivity refresh of spec 4.3: move `x` when it is more than 30 days behind. */
  private async refresh(
    tenant: Tenant,
    keys: SubjectKeys,
    content: RecordContent,
    storedX: Date,
    now: number,
  ): Promise<void> {
    const x = recordExpiry(content, {
      reverifyDays: tenant.config.reverifyDays,
      inactivityDays: tenant.config.inactivityDays,
      lastUse: now,
    });
    if (needsRefresh(storedX, x)) await tenant.records.touch(keys.lookupId, x);
  }

  /** The person picks a method (step 6 to 7). */
  choose(tenant: Tenant, cookie: string | null, method: string, client: string): Promise<FlowView> {
    return this.guard(tenant, () => this.chooseIn(tenant, cookie, method, client));
  }

  private async chooseIn(
    tenant: Tenant,
    cookie: string | null,
    method: string,
    client: string,
  ): Promise<FlowView> {
    const l = await this.load(tenant, cookie);
    if (!l) return this.invalid(tenant);
    if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
    if (l.flow.step !== 'methods' && l.flow.step !== 'failed') return this.render(tenant, l);
    const { main, fallback } = await this.offered(tenant, l);
    if (!main.includes(method) && !fallback.includes(method)) return this.render(tenant, l);
    const driverId = method.slice(0, method.indexOf(':'));
    const driver = tenant.drivers.get(driverId);
    const profile = l.app.config.profiles[l.flow.profile];
    if (!driver || !profile) return this.render(tenant, l);
    // Spec 5.4: one person must not use up the cap for everyone. Paid sessions are limited
    // per flow, per client address and per identifier; past a limit, paid methods are no
    // longer offered in this flow, as at the cap.
    if (tenant.methods.get(method)?.paid && !(await this.paidAllowed(tenant, l, client))) {
      l.flow.pq = true;
      l.flow.step = 'methods';
      await this.save(tenant, l);
      return this.methodsPage(tenant, l);
    }
    // Spec 5.4: a paid session is counted when it is created, and only while the cap has room.
    if (
      tenant.methods.get(method)?.paid &&
      !(await this.deps.costs.tryReserve(tenant, driverId, this.now()))
    ) {
      await this.countOnce(tenant, l, 'cap_reached');
      l.flow.step = 'methods';
      await this.save(tenant, l);
      return this.methodsPage(tenant, l);
    }
    const handle: FlowHandle = {
      tenant: tenant.id,
      returnUrl: `${tenant.issuer}/f/return`,
      requires: { zkp: profile.zkpOnly === true, doubleBlind: profile.doubleBlindOnly === true },
    };
    // Only the newest attempt's reference can deposit an outcome.
    await this.dropReference(tenant, l);
    l.flow.method = method;
    let url: string;
    let reference: string;
    let wallet: { sameDevice: string; crossDevice: string } | null = null;
    const isUrl = (u: unknown): u is string =>
      typeof u === 'string' && u.length <= 2048 && (u.startsWith('https://') || isLoopbackHttp(u));
    try {
      const h = await driver.start(handle, method.slice(driverId.length + 1));
      if (typeof h.reference !== 'string' || h.reference === '' || h.reference.length > 512) {
        throw new TypeError('invalid reference');
      }
      if (h.kind === 'redirect') {
        if (!isUrl(h.url)) throw new TypeError('invalid hand-over url');
        url = h.url;
      } else if (h.kind === 'wallet') {
        // Spec 6.4: "Open wallet" opens the wallet app; the QR code holds the other link.
        if (!isWalletLink(h.sameDevice) || !isWalletLink(h.crossDevice)) {
          throw new TypeError('invalid wallet hand-over');
        }
        url = ''; // unused: the wallet page stays on the service
        wallet = { sameDevice: h.sameDevice, crossDevice: h.crossDevice };
      } else {
        throw new TypeError('unsupported hand-over');
      }
      reference = h.reference;
    } catch {
      l.flow.step = 'failed';
      await this.save(tenant, l);
      return this.page(tenant, l, 'failed', { method: choice(tenant, method) });
    }
    await this.deps.redis.set(
      this.referenceKey(tenant, driverId, reference),
      flowHandle(l.secret),
      'PX',
      (FLOW_LIFETIME_SECONDS + FLOW_GRACE_SECONDS) * 1000,
    );
    // A new attempt starts without an outcome from an earlier one.
    await this.deps.redis.del(this.outcomeKey(tenant, l.secret));
    l.flow.ref = reference;
    l.flow.step = 'handover';
    if (wallet) {
      l.flow.wsd = wallet.sameDevice;
      l.flow.wcd = wallet.crossDevice;
    } else {
      delete l.flow.wsd;
      delete l.flow.wcd;
    }
    await this.save(tenant, l);
    // A wallet hand-over stays on the service's own page: QR code and "Open wallet".
    if (wallet) return this.walletPage(tenant, l);
    // A form's redirect must stay inside CSP form-action (spec 7.1): a hand-over to
    // another origin goes through a page that moves on by itself, not a 303.
    if (originOf(url) === originOf(tenant.publicUrl)) return { kind: 'redirect', location: url };
    return this.page(tenant, l, 'handover', {
      method: choice(tenant, method),
      handoverUrl: url,
    });
  }

  private walletPage(tenant: Tenant, l: Loaded): FlowView {
    return this.page(tenant, l, 'wallet', {
      ...(l.flow.method ? { method: choice(tenant, l.flow.method) } : {}),
      wallet: { sameDevice: l.flow.wsd as string, crossDevice: l.flow.wcd as string },
    });
  }

  /** From the failure page back to the method choice. */
  async methods(tenant: Tenant, cookie: string | null): Promise<FlowView> {
    return this.guard(tenant, async () => {
      const l = await this.load(tenant, cookie);
      if (!l) return this.invalid(tenant);
      if (this.timedOut(l.flow)) return this.page(tenant, l, 'timeout');
      if (l.flow.step === 'failed') {
        l.flow.step = 'methods';
        await this.save(tenant, l);
      }
      return this.render(tenant, l);
    });
  }

  /** Applies a deposited outcome exactly once, or shows the waiting page (S3). */
  private async collect(tenant: Tenant, l: Loaded): Promise<FlowView> {
    const deposited = await this.deps.redis.getdel(this.outcomeKey(tenant, l.secret));
    const [outcome, from] = (deposited ?? '').split(' ');
    // An outcome counts only from the attempt the flow is waiting for.
    const current = this.currentReferenceHandle(tenant, l);
    if (
      (outcome !== 'adult' && outcome !== 'not_adult' && outcome !== 'failed') ||
      current === null ||
      from !== current
    ) {
      if (l.flow.wsd && l.flow.wcd) return this.walletPage(tenant, l);
      return this.page(tenant, l, 'waiting', {
        ...(l.flow.method ? { method: choice(tenant, l.flow.method) } : {}),
      });
    }
    await this.dropReference(tenant, l);
    const now = this.now();
    const keys = this.keysOf(l);
    if (outcome === 'adult') {
      // The record is written only once this request has claimed the flow's end.
      return this.finish(tenant, l, 'confirmed', async () => {
        if (keys && l.app.config.rememberConfirmations && l.flow.method) {
          const m = tenant.methods.get(l.flow.method) as MethodDescriptor;
          await this.write(tenant, keys, {
            k: 'c',
            th: 18,
            at: now,
            m: l.flow.method,
            a: m.assurance,
            p: l.flow.profile,
          });
        }
      });
    }
    if (outcome === 'not_adult') {
      l.flow.step = 'not_adult';
      await this.save(tenant, l);
      // A live confirmation stays (second blue-team review SF5): one failed check, for
      // example a document an adult's camera could not read, must not undo it for every
      // app of the tenant, and an app vouching for someone else's subject must not be
      // able to wipe it. The flow still ends `not_confirmed`.
      // Free methods are never blocked (spec 5.3, Chris's decision on blue MF1 / crypto M2):
      // a block would let an app that vouches for a subject see a recent `not_adult` on the
      // flow pages. Only `paidBlockDays` writes a record, and only for paid methods; `u` is
      // `now`, so free methods stay open.
      const paidDays = tenant.config.paidBlockDays;
      if (keys && paidDays !== null) {
        const existing = await readRecord(tenant, keys, now);
        if (existing?.content.k !== 'c')
          await this.write(tenant, keys, { k: 'b', u: now, pu: now + paidDays * DAY });
      }
      return this.page(tenant, l, 'not_confirmed');
    }
    // failed: nothing is written (spec 3.1 step 9).
    l.flow.step = 'failed';
    await this.save(tenant, l);
    return this.page(tenant, l, 'failed', {
      ...(l.flow.method ? { method: choice(tenant, l.flow.method) } : {}),
    });
  }

  private keysOf(l: Loaded): SubjectKeys | null {
    if (!l.flow.lid || !l.flow.ck) return null;
    return {
      lookupId: new Uint8Array(Buffer.from(l.flow.lid, 'base64url')),
      contentKey: new Uint8Array(Buffer.from(l.flow.ck, 'base64url')),
    };
  }

  private async write(tenant: Tenant, keys: DerivedKeys, content: RecordContent): Promise<void> {
    const now = this.now();
    const c = sealRecord(content, keys.contentKey, tenant.id, keys.lookupId);
    const x = recordExpiry(content, {
      reverifyDays: tenant.config.reverifyDays,
      inactivityDays: tenant.config.inactivityDays,
      lastUse: now,
    });
    await tenant.records.write(keys.lookupId, c, x);
  }

  private currentReferenceHandle(tenant: Tenant, l: Loaded): string | null {
    if (!l.flow.ref || !l.flow.method) return null;
    const driverId = l.flow.method.slice(0, l.flow.method.indexOf(':'));
    return referenceHandle(tenant.redisKey, driverId, l.flow.ref);
  }

  private async dropReference(tenant: Tenant, l: Loaded): Promise<void> {
    if (!l.flow.ref || !l.flow.method) return;
    const driverId = l.flow.method.slice(0, l.flow.method.indexOf(':'));
    await this.deps.redis.del(this.referenceKey(tenant, driverId, l.flow.ref));
    // The driver may stop working on it (a poll loop, a session at the provider).
    try {
      tenant.drivers.get(driverId)?.cancel?.(l.flow.ref);
    } catch {
      // A driver's cleanup never breaks a flow.
    }
    delete l.flow.ref;
    delete l.flow.wsd;
    delete l.flow.wcd;
  }

  /** "Back to {product}" from any page of a running flow: ends it `not_confirmed` (M1). */
  async back(tenant: Tenant, cookie: string | null): Promise<FlowView> {
    return this.guard(tenant, async () => {
      const l = await this.load(tenant, cookie);
      if (!l) return this.invalid(tenant);
      await this.dropReference(tenant, l);
      return this.finish(tenant, l, 'not_confirmed');
    });
  }

  /** The one way out (step 10): one code, one 303. A finished flow issues no second code. */
  private async finish(
    tenant: Tenant,
    l: Loaded,
    result: DacResult,
    onClaimed?: () => Promise<void>,
  ): Promise<FlowView> {
    const { redis } = this.deps;
    // Deleting the flow is the claim: of concurrent finishers, exactly one deletes it.
    const deleted = await redis.del(sealedKey(tenant, 'flow', l.secret));
    await redis.del(this.outcomeKey(tenant, l.secret));
    if (deleted !== 1) return this.invalid(tenant);
    await onClaimed?.();
    const answer = await signAnswer(tenant.signer, {
      iss: tenant.issuer,
      aud: l.app.id,
      iat: this.now(),
      req: l.flow.jti,
      state: l.flow.state,
      result,
    });
    const code = await issueCode(redis, tenant, l.app.id, answer, this.now());
    await this.count(tenant, l.app.id, result);
    return {
      kind: 'redirect',
      location: returnWithCode(l.flow.returnUri, code),
      clearCookie: true,
    };
  }

  /**
   * Deposits a driver's outcome for the flow its reference belongs to (spec
   * 3.3). Idempotent: the first outcome for a reference wins; a reference that
   * is unknown, or whose flow has collected its outcome, is dropped silently.
   */
  async deposit(tenant: Tenant, driver: string, reference: string, outcome: string): Promise<void> {
    if (typeof reference !== 'string' || reference === '' || reference.length > 512) return;
    const refHandle = referenceHandle(tenant.redisKey, driver, reference);
    const handle = await this.deps.redis.get(`${tenant.prefix}ref:${refHandle}`);
    if (!handle) return;
    // The outcome names the attempt it belongs to by its reference handle, never the reference.
    await this.deps.redis.set(
      `${tenant.prefix}out:${handle}`,
      `${outcome} ${refHandle}`,
      'PX',
      (FLOW_LIFETIME_SECONDS + FLOW_GRACE_SECONDS) * 1000,
      'NX',
    );
  }
}
