// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The hosted deletion page, spec 5.7: address, code, delete. The address is
// authenticated by a code exactly as in a flow (5.2), under the same limits
// (5.1: the per-address and per-client code counters are shared with every
// flow). Only then does the derivation run (M5). The answer is "Deleted."
// whether or not a record existed, with the same bytes either way.
//
// State lives in Redis sealed under a random secret held in its own cookie,
// so a deletion in one tab does not touch a flow in another.

import { flowHandle, toBase64Url } from '@herodes/formats';
import type { Redis } from 'ioredis';
import { type Clock, seconds } from './clock.js';
import {
  addressOf,
  deleteMail,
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
import { type EmailNotice, type FlowView, type PageName, pageContext } from './flow.js';
import { codeAllowed, type RateLimiter } from './ratelimit.js';
import { getSealed, newSecret, putSealed, sealedKey, secretFrom } from './sealed.js';
import type { SubjectKeys } from './subject.js';
import type { Tenant } from './tenant.js';

/** A deletion lives this long from its first code. */
export const DELETION_SECONDS = 30 * 60;

interface DeletionState {
  v: 1;
  email: string;
  ecode?: string;
  eexp?: number;
  eid: string;
  started: number;
}

export interface DeletionDeps {
  redis: Redis;
  clock: Clock;
  derive(tenant: Tenant, app: string, subject: string): Promise<SubjectKeys>;
  mailer(tenant: Tenant): Mailer;
  limiter: RateLimiter;
}

export class DeletionEngine {
  constructor(private readonly deps: DeletionDeps) {}

  private now(): number {
    return seconds(this.deps.clock);
  }

  private view(tenant: Tenant, page: PageName, extra: Partial<FlowView> = {}): FlowView {
    return {
      kind: 'page',
      page,
      ctx: pageContext(tenant, null, 'restricted'),
      ...extra,
    } as FlowView;
  }

  private async load(
    tenant: Tenant,
    cookie: string | null,
  ): Promise<{ secret: Uint8Array; state: DeletionState } | null> {
    const secret = cookie ? secretFrom(cookie) : null;
    if (!secret) return null;
    const state = await getSealed<DeletionState>(this.deps.redis, tenant, 'del', secret);
    if (state?.v !== 1 || this.now() >= state.started + DELETION_SECONDS) return null;
    return { secret, state };
  }

  private codePage(tenant: Tenant, state: DeletionState, notice?: EmailNotice): FlowView {
    return this.view(tenant, 'delete_code', {
      email: addressOf(state.email),
      ...(notice ? { notice } : {}),
    });
  }

  /** The address form. */
  show(tenant: Tenant): FlowView {
    return this.view(tenant, 'delete_email');
  }

  /**
   * "Send code" and "Send again". "Send again" (no address posted) reuses the
   * address of the running deletion; a new address starts a new deletion.
   */
  async sendCode(
    tenant: Tenant,
    cookie: string | null,
    typed: string | null,
    client: string,
  ): Promise<FlowView> {
    const running = await this.load(tenant, cookie);
    const subject = typed === null && running ? running.state.email : emailSubject(typed);
    if (!subject) return this.view(tenant, 'delete_email', { notice: 'invalid_address' });
    const now = this.now();
    let secret: Uint8Array;
    let setCookie: string | undefined;
    let state: DeletionState;
    if (running && running.state.email === subject) {
      secret = running.secret;
      state = running.state;
    } else {
      const fresh = newSecret();
      secret = fresh.secret;
      setCookie = fresh.text;
      state = { v: 1, email: subject, eid: '', started: now };
    }
    // A refusal keeps the running deletion: the cookie changes only once a new one is stored.
    const refuse = (notice: EmailNotice): FlowView =>
      running && running.state.email === subject && state.ecode
        ? this.codePage(tenant, state, notice)
        : this.view(tenant, 'delete_email', { notice });
    const sendsKey = `${tenant.prefix}ds:${flowHandle(secret)}`;
    const sends = await this.deps.redis.incr(sendsKey);
    if (sends === 1) await this.deps.redis.pexpire(sendsKey, DELETION_SECONDS * 1000);
    if (sends > EMAIL_SENDS_PER_FLOW) {
      return refuse(state.ecode ? 'too_many_codes' : 'delete_codes_used_up');
    }
    if (!(await codeAllowed(this.deps.limiter, tenant, subject, client, now))) {
      await this.deps.redis.decr(sendsKey);
      return refuse('rate_limited');
    }
    const code = newEmailCode();
    const mail = deleteMail(tenant.config.operator, code);
    try {
      await this.deps.mailer(tenant).send(addressOf(subject), mail.subject, mail.text);
    } catch {
      return refuse('send_failed');
    }
    const ttl = this.ttl(state);
    if (ttl <= 0) return this.view(tenant, 'delete_email', { notice: 'expired_code' });
    state.ecode = code;
    state.eexp = this.now() + EMAIL_CODE_SECONDS;
    state.eid = toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
    await putSealed(this.deps.redis, tenant, 'del', secret, state, ttl);
    return { ...this.codePage(tenant, state), ...(setCookie ? { setCookie } : {}) };
  }

  /** What is left of a deletion's life, in milliseconds. */
  private ttl(state: DeletionState): number {
    return (state.started + DELETION_SECONDS - this.now()) * 1000;
  }

  /** "Confirm": once the code matches, derive and delete; "Deleted." either way. */
  async checkCode(tenant: Tenant, cookie: string | null, typed: string | null): Promise<FlowView> {
    const running = await this.load(tenant, cookie);
    if (!running) return this.view(tenant, 'delete_email', { notice: 'expired_code' });
    const { secret, state } = running;
    if (!state.ecode || state.eexp === undefined) return this.codePage(tenant, state, 'exhausted');
    if (state.eexp <= this.now()) return this.codePage(tenant, state, 'expired_code');
    const key = `${tenant.prefix}da:${flowHandle(secret)}:${state.eid}`;
    const attempts = await this.deps.redis.incr(key);
    if (attempts === 1) await this.deps.redis.pexpire(key, EMAIL_CODE_SECONDS * 1000);
    const code = typedCode(typed);
    const right = attempts <= EMAIL_CODE_ATTEMPTS && code !== null && sameCode(state.ecode, code);
    if (!right) {
      if (attempts >= EMAIL_CODE_ATTEMPTS) {
        delete state.ecode;
        delete state.eexp;
        const ttl = this.ttl(state);
        if (ttl > 0) await putSealed(this.deps.redis, tenant, 'del', secret, state, ttl, 'XX');
        return this.codePage(tenant, state, 'exhausted');
      }
      return this.codePage(tenant, state, 'wrong_code');
    }
    // The code is used up before the slow part, so it cannot be raced twice.
    const taken = await this.deps.redis.del(sealedKey(tenant, 'del', secret));
    await this.deps.redis.del(key);
    if (taken !== 1) return this.view(tenant, 'delete_email', { notice: 'expired_code' });
    let keys: SubjectKeys;
    try {
      // `email:` subjects have no app scope (spec 4.1): any app of the tenant gives the same keys.
      const anyApp = tenant.apps.keys().next().value as string;
      keys = await this.deps.derive(tenant, anyApp, state.email);
    } catch (e) {
      if (e instanceof Busy) {
        // Nothing was deleted: put the deletion back so the person can confirm again.
        const ttl = this.ttl(state);
        if (ttl > 0) await putSealed(this.deps.redis, tenant, 'del', secret, state, ttl);
        return this.view(tenant, 'busy');
      }
      throw e;
    }
    await tenant.records.delete(keys.lookupId);
    return this.view(tenant, 'deleted', { clearCookie: true });
  }
}
