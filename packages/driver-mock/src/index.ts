// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The mock driver: a proof source that decides by method, for tests and
// development. Never configure it for a tenant that serves real people.
//
//   mock:pass    reports adult
//   mock:fail    reports not_adult
//   mock:error   reports failed (technical failure)
//   mock:slow    reports adult `slowMs` after the browser came back
//   mock:paid    reports adult; declared paid, so it needs a cost cap
//   mock:paid-error  reports failed; declared paid (the "Try again" loop of spec 5.4)
//   mock:zkp     reports adult; declared zkp, EU-certified and double-blind
//   mock:broken  throws when the session starts (a driver error)
//
// Hand-over is a redirect to /t/<tenant>/drivers/mock/complete?ref=<reference>,
// which reports (except for mock:slow) and sends the browser back to the flow.
// Each visit reports again, as a provider repeating its webhook would; the core
// applies only the first outcome.

import type {
  Driver,
  DriverContext,
  DriverRouter,
  FlowHandle,
  Handover,
  MethodDescriptor,
  Outcome,
} from '@herodes/core';

export interface MockConfig {
  /** Delay before mock:slow reports. Default 2000 ms. */
  slowMs?: number;
  /**
   * Serve the hand-over under another origin of the same server (for example
   * `http://localhost:8080` next to `http://127.0.0.1:8080`), so tests see a
   * hand-over that leaves the service's origin, as a real provider's does.
   */
  handoverOrigin?: string;
}

const free = { paid: false, euCertified: false, zkp: false, doubleBlind: false } as const;

export const MOCK_METHODS: readonly MethodDescriptor[] = [
  { id: 'pass', assurance: 'verified', ...free, label: 'Test: pass', hint: 'always confirms' },
  {
    id: 'fail',
    assurance: 'verified',
    ...free,
    label: 'Test: under 18',
    hint: 'always says not 18',
  },
  {
    id: 'error',
    assurance: 'verified',
    ...free,
    label: 'Test: error',
    hint: 'always fails technically',
  },
  {
    id: 'slow',
    assurance: 'verified',
    ...free,
    label: 'Test: slow',
    hint: 'confirms after a delay',
  },
  {
    id: 'paid',
    assurance: 'verified',
    ...free,
    paid: true,
    label: 'Test: paid',
    hint: 'confirms; counts against the cost cap',
  },
  {
    id: 'paid-error',
    assurance: 'verified',
    ...free,
    paid: true,
    label: 'Test: paid error',
    hint: 'fails technically; counts against the cost cap',
  },
  {
    id: 'zkp',
    assurance: 'verified',
    paid: false,
    euCertified: true,
    zkp: true,
    doubleBlind: true,
    label: 'Test: zero-knowledge',
    hint: 'confirms; declared EU-certified, ZKP and double-blind',
  },
  {
    id: 'broken',
    assurance: 'verified',
    ...free,
    label: 'Test: broken',
    hint: 'the driver fails before the hand-over',
  },
];

const OUTCOME: Record<string, Outcome> = {
  pass: 'adult',
  fail: 'not_adult',
  error: 'failed',
  slow: 'adult',
  paid: 'adult',
  'paid-error': 'failed',
  zkp: 'adult',
  broken: 'failed',
};

/** Sessions live this long in memory. */
const SESSION_MS = 60 * 60 * 1000;
const REF = /^[A-Za-z0-9_-]{22}$/;

interface Session {
  method: string;
  returnUrl: string;
  until: number;
}

export class MockDriver implements Driver {
  readonly id = 'mock';
  readonly methods = MOCK_METHODS;
  #ctx: DriverContext | null = null;
  #slowMs = 2000;
  #handoverOrigin: string | null = null;
  readonly #sessions = new Map<string, Session>();

  async configure(cfg: unknown, ctx: DriverContext): Promise<void> {
    if (typeof cfg !== 'object' || cfg === null) throw new TypeError('invalid mock configuration');
    const { slowMs, costCap, handoverOrigin, ...rest } = cfg as Record<string, unknown>;
    if (Object.keys(rest).length > 0) throw new TypeError('invalid mock configuration');
    if (slowMs !== undefined) {
      if (
        typeof slowMs !== 'number' ||
        !Number.isInteger(slowMs) ||
        slowMs < 0 ||
        slowMs > 600_000
      ) {
        throw new TypeError('invalid mock configuration');
      }
      this.#slowMs = slowMs;
    }
    if (handoverOrigin !== undefined) {
      if (typeof handoverOrigin !== 'string') throw new TypeError('invalid mock configuration');
      let origin: string;
      try {
        origin = new URL(handoverOrigin).origin;
      } catch {
        throw new TypeError('invalid mock configuration');
      }
      if (origin !== handoverOrigin) throw new TypeError('invalid mock configuration');
      this.#handoverOrigin = origin;
    }
    void costCap; // checked by the core
    this.#ctx = ctx;
  }

  routes(r: DriverRouter): void {
    r.get('/complete', (req) => this.#complete(req));
  }

  async start(flow: FlowHandle, method: string): Promise<Handover> {
    const ctx = this.#context();
    if (!(method in OUTCOME)) throw new TypeError('unknown mock method');
    if (method === 'broken') throw new TypeError('mock driver failure');
    const reference = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    const now = ctx.clock.now();
    for (const [ref, s] of this.#sessions) if (s.until <= now) this.#sessions.delete(ref);
    this.#sessions.set(reference, { method, returnUrl: flow.returnUrl, until: now + SESSION_MS });
    const url = new URL(ctx.publicUrl(`/complete?ref=${reference}`));
    return {
      kind: 'redirect',
      url: this.#handoverOrigin ? `${this.#handoverOrigin}${url.pathname}${url.search}` : url.href,
      reference,
    };
  }

  #context(): DriverContext {
    if (!this.#ctx) throw new TypeError('mock driver not configured');
    return this.#ctx;
  }

  async #complete(req: Request): Promise<Response> {
    const ctx = this.#context();
    const ref = new URL(req.url).searchParams.get('ref') ?? '';
    const session = REF.test(ref) ? this.#sessions.get(ref) : undefined;
    if (!session) return new Response('Not Found\n', { status: 404 });
    const outcome = OUTCOME[session.method] as Outcome;
    if (session.method === 'slow') {
      setTimeout(() => {
        ctx.report(ref, outcome).catch(() => {});
      }, this.#slowMs);
    } else {
      await ctx.report(ref, outcome);
    }
    return new Response(null, {
      status: 303,
      headers: { location: session.returnUrl, 'cache-control': 'no-store' },
    });
  }
}

export function createMockDriver(): Driver {
  return new MockDriver();
}
