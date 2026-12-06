// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The eudi driver (spec 6.4): the EU age verification app (`eudi:av-app`)
// and scheme-conforming EUDI wallets (`eudi:wallet`), through the official
// verifier backend running as a sidecar on the stack's internal network.
//
// Each start opens two transactions at the sidecar, because the sidecar
// decides per transaction how its result is read:
//
// - cross-device: no redirect; the QR code holds its link, and the driver
//   polls the sidecar until the result is there;
// - same-device: "Open wallet" opens the wallet app; the wallet comes back
//   to `/return` with a `response_code`, and only that code reads the result
//   (S4). `/return` carries no handle of ours: the core names the attempt
//   from the flow cookie (`ctx.attemptOf`), so the result is read only in the
//   browser that started the flow, and a link passed to someone else's phone
//   completes nothing there.
//
// Only `adult`, `not_adult` or `failed` leaves this driver, through
// `ctx.report`. Transaction ids, nonces and response codes stay in its memory
// and are never logged. v0.1.0 has no zero-knowledge route (spec 14): both
// methods declare `zkp: false`, and a flow that requires ZKP is refused.

import type {
  Driver,
  DriverContext,
  DriverRouter,
  FlowHandle,
  Handover,
  MethodDescriptor,
  Outcome,
} from '@herodes/core';
import type { EudiMethod } from './dcql.js';
import {
  createPresentation,
  fetchResult,
  newNonce,
  type PresentationResult,
  type VerifierConfig,
  VerifierUnavailable,
} from './verifier.js';

export { type CborValue, decodeCbor } from './cbor.js';
export { ATTESTATION, CLAIM, CREDENTIAL_ID, dcqlQuery, type EudiMethod } from './dcql.js';
export { assertEnforcing, SIDECAR_SETTINGS } from './trust.js';
export {
  ageOver18,
  createPresentation,
  fetchResult,
  type Presentation,
  type PresentationResult,
  VerifierUnavailable,
} from './verifier.js';

const certified = { paid: false, euCertified: true, zkp: false } as const;

export const EUDI_METHODS: readonly MethodDescriptor[] = [
  {
    id: 'av-app',
    assurance: 'verified',
    ...certified,
    // Offline attestation, one attribute, no issuer call (spike 1D).
    doubleBlind: true,
    label: 'EU age verification app',
    hint: '',
  },
  {
    id: 'wallet',
    assurance: 'verified',
    ...certified,
    // Depends on the national wallet (spike 1D): not claimed.
    doubleBlind: false,
    label: 'EU Digital Identity Wallet',
    hint: 'uses your wallet app',
  },
];

/** An attempt lives as long as a flow may (spec 3.3), then reports `failed`. */
export const SESSION_SECONDS = 30 * 60;
const POLL_CONCURRENCY = 8;

export interface EudiConfig {
  /** Base URL of the sidecar's internal API. */
  verifierUrl: string;
  /** URI scheme of the wallet link per method; default `openid4vp` (OpenID4VP 1.0). */
  linkScheme?: Partial<Record<EudiMethod, string>>;
  /** How often cross-device attempts are polled; default 2000 ms. */
  pollMs?: number;
}

interface Session {
  method: EudiMethod;
  returnUrl: string;
  until: number;
  cross: string;
  same: string;
  /** A same-device response code whose result could not be read yet (sidecar down). */
  code?: string;
  /** A report is on its way; no second one starts. */
  reporting?: boolean;
}

function invalid(): never {
  throw new TypeError('invalid eudi configuration');
}

function parseConfig(
  cfg: unknown,
): Required<EudiConfig> & { linkScheme: Record<EudiMethod, string> } {
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) invalid();
  const { verifierUrl, linkScheme, pollMs, costCap, ...rest } = cfg as Record<string, unknown>;
  if (Object.keys(rest).length > 0) invalid();
  void costCap; // the core's; both methods are free
  if (typeof verifierUrl !== 'string') invalid();
  let url: URL;
  try {
    url = new URL(verifierUrl);
  } catch {
    invalid();
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.search || url.hash) invalid();
  if (url.username || url.password) invalid();
  const schemes: Record<EudiMethod, string> = { 'av-app': 'openid4vp', wallet: 'openid4vp' };
  if (linkScheme !== undefined) {
    if (typeof linkScheme !== 'object' || linkScheme === null || Array.isArray(linkScheme))
      invalid();
    for (const [k, v] of Object.entries(linkScheme)) {
      if (k !== 'av-app' && k !== 'wallet') invalid();
      if (typeof v !== 'string' || !/^[a-z][a-z0-9+.-]{0,31}$/.test(v)) invalid();
      if (['http', 'https', 'javascript', 'data', 'file', 'vbscript', 'blob'].includes(v))
        invalid();
      schemes[k] = v;
    }
  }
  let poll = 2000;
  if (pollMs !== undefined) {
    if (
      typeof pollMs !== 'number' ||
      !Number.isInteger(pollMs) ||
      pollMs < 100 ||
      pollMs > 10_000
    ) {
      invalid();
    }
    poll = pollMs;
  }
  return { verifierUrl: url.href.replace(/\/+$/, ''), linkScheme: schemes, pollMs: poll };
}

function random(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');
}

const NOT_FOUND = () => new Response('Not Found\n', { status: 404 });

function seeOther(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

export class EudiDriver implements Driver {
  readonly id = 'eudi';
  readonly methods = EUDI_METHODS;
  #ctx: DriverContext | null = null;
  #verifier: VerifierConfig = { url: '' };
  #schemes: Record<EudiMethod, string> = { 'av-app': 'openid4vp', wallet: 'openid4vp' };
  #pollMs = 2000;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #polling = false;
  /** Where browsers go back to; the same for every flow of the tenant. */
  #returnUrl: string | null = null;
  readonly #sessions = new Map<string, Session>();

  /** `fetch` is for tests; the server passes none. */
  constructor(private readonly fetcher?: typeof fetch) {}

  async configure(cfg: unknown, ctx: DriverContext): Promise<void> {
    const c = parseConfig(cfg);
    this.#verifier = { url: c.verifierUrl, ...(this.fetcher ? { fetch: this.fetcher } : {}) };
    this.#schemes = c.linkScheme;
    this.#pollMs = c.pollMs;
    this.#ctx = ctx;
  }

  routes(r: DriverRouter): void {
    r.get('/return', (req) => this.#return(req));
  }

  #context(): DriverContext {
    if (!this.#ctx) throw new TypeError('eudi driver not configured');
    return this.#ctx;
  }

  async start(flow: FlowHandle, method: string): Promise<Handover> {
    const ctx = this.#context();
    if (method !== 'av-app' && method !== 'wallet') throw new TypeError('unknown eudi method');
    // No ZKP route at v0.1.0 (spec 14); the loader refuses such profiles, this is the backstop.
    if (flow.requires.zkp) throw new TypeError('zero-knowledge presentation not available');
    const descriptor = EUDI_METHODS.find((m) => m.id === method) as MethodDescriptor;
    if (flow.requires.doubleBlind && !descriptor.doubleBlind) {
      throw new TypeError('method is not double-blind');
    }
    const reference = random(16);
    const scheme = this.#schemes[method];
    const [cross, same] = await Promise.all([
      createPresentation(this.#verifier, { method, nonce: newNonce(), scheme }),
      createPresentation(this.#verifier, {
        method,
        nonce: newNonce(),
        scheme,
        redirectTemplate: ctx.publicUrl('/return?response_code={RESPONSE_CODE}'),
      }),
    ]);
    const now = ctx.clock.now();
    this.#sessions.set(reference, {
      method,
      returnUrl: flow.returnUrl,
      until: now + SESSION_SECONDS * 1000,
      cross: cross.transactionId,
      same: same.transactionId,
    });
    this.#returnUrl = flow.returnUrl;
    this.#schedule();
    return {
      kind: 'wallet',
      sameDevice: same.link,
      crossDevice: cross.link,
      reference,
    };
  }

  /**
   * The wallet's way back (same-device). The attempt is the one the flow
   * cookie's flow waits on (S4): in any other browser nothing happens.
   */
  async #return(req: Request): Promise<Response> {
    const ctx = this.#context();
    const code = new URL(req.url).searchParams.get('response_code');
    const ref = await ctx.attemptOf(req);
    const s = ref ? this.#sessions.get(ref) : undefined;
    if (ref && s && code) {
      let result: PresentationResult = 'pending';
      try {
        result = await fetchResult(this.#verifier, s.method, s.same, code);
      } catch (e) {
        if (!(e instanceof VerifierUnavailable)) throw e;
      }
      if (result !== 'pending') await this.#report(ref, result).catch(() => {});
      // Asked again by the poll loop, e.g. when the sidecar was down just now.
      else if (this.#sessions.has(ref)) s.code = code;
    }
    const back = s?.returnUrl ?? this.#returnUrl;
    return back ? seeOther(back) : NOT_FOUND();
  }

  /** Reports once; the attempt ends only when the core has taken the outcome. */
  async #report(ref: string, outcome: Outcome): Promise<void> {
    const s = this.#sessions.get(ref);
    if (!s || s.reporting) return;
    s.reporting = true;
    try {
      await this.#context().report(ref, outcome);
      this.#sessions.delete(ref);
    } finally {
      s.reporting = false;
    }
  }

  /** The core dropped the attempt (back, another method, a new try): stop polling it. */
  cancel(reference: string): void {
    this.#sessions.delete(reference);
  }

  #schedule(): void {
    if (this.#timer || this.#sessions.size === 0) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.pollOnce()
        .catch(() => {})
        .finally(() => this.#schedule());
    }, this.#pollMs);
    // Never keeps the process alive on its own.
    (this.#timer as { unref?: () => void }).unref?.();
  }

  /**
   * One round over the open attempts: expired ones report `failed`; the
   * cross-device transaction of the others is asked for its result. Public
   * for tests; the timer calls it every `pollMs` while attempts are open.
   */
  async pollOnce(): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      const now = this.#context().clock.now();
      const open: Array<[string, Session]> = [];
      for (const [ref, s] of this.#sessions) {
        if (s.until <= now) await this.#report(ref, 'failed').catch(() => {});
        else open.push([ref, s]);
      }
      for (let i = 0; i < open.length; i += POLL_CONCURRENCY) {
        await Promise.all(
          open.slice(i, i + POLL_CONCURRENCY).map(async ([ref, s]) => {
            let result: PresentationResult;
            try {
              result = await fetchResult(this.#verifier, s.method, s.cross);
              if (result === 'pending' && s.code) {
                result = await fetchResult(this.#verifier, s.method, s.same, s.code);
              }
            } catch {
              return; // unreachable now; asked again next round
            }
            if (result !== 'pending') await this.#report(ref, result).catch(() => {});
          }),
        );
      }
    } finally {
      this.#polling = false;
    }
  }

  /** Open attempts; for tests. */
  get openAttempts(): number {
    return this.#sessions.size;
  }
}

export function createEudiDriver(): Driver {
  return new EudiDriver();
}
