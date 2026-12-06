// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Open attempts of a hosted-flow driver (spec 6.5): the person is sent to the
// provider by redirect, and the provider's result is read with the API key,
// never taken from a callback. Three things make the driver read it:
//
// - the provider's signed webhook (a trigger only: its body is not trusted
//   for the result, so duplicate, late or out-of-order webhooks are harmless);
// - the browser coming back to `/return`, for the attempt its flow cookie
//   waits on (`ctx.attemptOf`), which covers a return before the webhook;
// - a slow poll of attempts whose browser came back while the result was
//   still pending (a document check, a manual review), in case no webhook
//   arrives.
//
// An attempt that is still open when its time is up reports `failed`.
// Provider session ids stay in this memory and are never logged. The same
// file is in `@herodes/driver-didit`; keep them in step.

import type { DriverContext, Outcome } from '@herodes/core';

export type Verdict = Outcome | 'pending';

export interface Attempt {
  /** The provider's session id. */
  session: string;
  /** The method part of `<driver>:<method>`. */
  method: string;
  returnUrl: string;
  /** Milliseconds; after this the attempt reports `failed`. */
  until: number;
  /** The browser came back; poll until the result is final. */
  returned?: boolean;
  /** A report is on its way; no second one starts. */
  reporting?: boolean;
}

const POLL_CONCURRENCY = 8;

const NOT_FOUND = () => new Response('Not Found\n', { status: 404 });

export function seeOther(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

/** Every call to a provider gives up after this long (a stalled read must not stall the poll). */
export const PROVIDER_TIMEOUT_MS = 10_000;

/**
 * Reads a request body of at most `max` bytes, or null: the declared length is
 * checked first, and the stream is cut off at the cap, so a large body is
 * never held in memory.
 */
export async function readBody(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (!Number.isFinite(declared) || declared > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The tenant's flow return (`<issuer>/f/return`), from the driver's own mount. */
export function flowReturnUrl(ctx: DriverContext): string {
  return ctx.publicUrl('/').replace(/\/drivers\/[^/]+\/$/, '/f/return');
}

export function randomReference(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
}

export class Attempts {
  readonly #open = new Map<string, Attempt>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #polling = false;
  /** Where browsers go back to: the tenant's flow return, the same for every flow. */
  #returnUrl: string | null = null;

  constructor(
    private readonly ctx: () => DriverContext,
    /** Reads the provider's result for an attempt; throws when the provider cannot be reached. */
    private readonly read: (attempt: Attempt, reference: string) => Promise<Verdict>,
    /** Called once an attempt has ended (reported or cancelled), e.g. to delete the provider session. */
    private readonly ended: (attempt: Attempt) => void,
    private readonly pollMs: () => number,
  ) {}

  /** Sets the tenant's flow return, so a return after a restart still lands on the flow. */
  setReturnUrl(url: string): void {
    this.#returnUrl = url;
  }

  add(reference: string, attempt: Attempt): void {
    const now = this.ctx().clock.now();
    // Attempts of browsers that never came back are reported by the poll; this keeps memory bounded too.
    for (const [ref, a] of this.#open) {
      if (a.until + 60_000 <= now) {
        this.#open.delete(ref);
        this.ended(a);
      }
    }
    this.#open.set(reference, attempt);
    this.#returnUrl = attempt.returnUrl;
    this.#schedule();
  }

  get(reference: string): Attempt | undefined {
    return this.#open.get(reference);
  }

  /** The reference of the open attempt with this provider session. */
  bySession(session: string): string | undefined {
    for (const [ref, a] of this.#open) if (a.session === session) return ref;
    return undefined;
  }

  cancel(reference: string): void {
    const a = this.#open.get(reference);
    if (!a) return;
    this.#open.delete(reference);
    this.ended(a);
  }

  /** Reads the attempt's result and reports it if it is final. */
  async settle(reference: string): Promise<Verdict> {
    const a = this.#open.get(reference);
    if (!a) return 'pending';
    let verdict: Verdict;
    try {
      verdict = await this.read(a, reference);
    } catch {
      return 'pending'; // the provider is unreachable now; the poll or a webhook asks again
    }
    if (verdict !== 'pending') await this.#report(reference, verdict).catch(() => {});
    return verdict;
  }

  /**
   * The browser's way back from the provider. Whatever the provider appended
   * to the URL is ignored: the attempt is the one the flow cookie waits on
   * (S4), and its result is read with the API key.
   */
  async onReturn(req: Request): Promise<Response> {
    const ref = await this.ctx().attemptOf(req);
    const a = ref ? this.#open.get(ref) : undefined;
    if (ref && a) {
      if ((await this.settle(ref)) === 'pending' && this.#open.has(ref)) {
        a.returned = true;
        this.#schedule();
      }
    }
    const back = a?.returnUrl ?? this.#returnUrl;
    return back ? seeOther(back) : NOT_FOUND();
  }

  /** Reports once; the attempt ends only when the core has taken the outcome. */
  async #report(reference: string, outcome: Outcome): Promise<void> {
    const a = this.#open.get(reference);
    if (!a || a.reporting) return;
    a.reporting = true;
    try {
      await this.ctx().report(reference, outcome);
      if (this.#open.get(reference) === a) {
        this.#open.delete(reference);
        this.ended(a);
      }
    } finally {
      a.reporting = false;
    }
  }

  #schedule(): void {
    if (this.#timer || this.#open.size === 0) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.pollOnce()
        .catch(() => {})
        .finally(() => this.#schedule());
    }, this.pollMs());
    // Never keeps the process alive on its own.
    (this.#timer as { unref?: () => void }).unref?.();
  }

  /**
   * One round: attempts past their time report `failed`; attempts whose
   * browser came back are read again. Public for tests.
   */
  async pollOnce(): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      const now = this.ctx().clock.now();
      const due: string[] = [];
      for (const [ref, a] of this.#open) {
        if (a.until <= now) await this.#report(ref, 'failed').catch(() => {});
        else if (a.returned) due.push(ref);
      }
      for (let i = 0; i < due.length; i += POLL_CONCURRENCY) {
        await Promise.all(due.slice(i, i + POLL_CONCURRENCY).map((ref) => this.settle(ref)));
      }
    } finally {
      this.#polling = false;
    }
  }

  get size(): number {
    return this.#open.size;
  }
}
