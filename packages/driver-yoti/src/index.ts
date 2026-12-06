// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The yoti driver (spec 6.5, spike 1B in docs/findings/yoti-didit.md): Yoti's
// Age Verification Service, hosted flow by redirect.
//
// Every session is of type `OVER` with threshold 18 for exactly one method,
// so Yoti's result can say only whether the person passed that threshold:
// `age` holds the threshold, not the age (never type `AGE`, which returns the
// real age). The notification Yoti posts per attempt is signed in its body
// (RSA-PSS with Yoti's published key); it is only a trigger, and the result
// is then read by session id with the API key. Only `adult`, `not_adult` or
// `failed` leaves this driver, through `ctx.report`; whatever else Yoti
// returns (`evidence_id`, attempts) is dropped in memory and never logged.
//
//   COMPLETE                     → adult (age = 18, type OVER, our reference)
//   FAIL                         → not_adult (age estimation: failed, see verdictOf)
//   ERROR, CANCELLED, EXPIRED    → failed
//   PENDING, IN_PROGRESS, PROCESSING → still waiting
//
// Built against Yoti's public API reference without a sandbox account: the
// provider mock in tests/ follows the documented shapes. See the README.

import type {
  Driver,
  DriverContext,
  DriverRouter,
  FlowHandle,
  Handover,
  MethodDescriptor,
} from '@herodes/core';
import {
  type Attempt,
  Attempts,
  flowReturnUrl,
  PROVIDER_TIMEOUT_MS,
  randomReference,
  readBody,
  type Verdict,
} from './attempts.js';
import { importNotificationKey, verifyNotification } from './signature.js';

export { importNotificationKey, verifyNotification } from './signature.js';

// The label is the provider: the hand-over and waiting pages name it (docs/copy.md).
const commercial = { paid: true, euCertified: false, zkp: false, doubleBlind: false } as const;

export const YOTI_METHODS: readonly MethodDescriptor[] = [
  {
    id: 'digital-id',
    assurance: 'verified',
    ...commercial,
    label: 'Yoti',
    hint: 'check with the Yoti app, handled by Yoti',
  },
  {
    id: 'age-estimation',
    assurance: 'estimated',
    ...commercial,
    label: 'Yoti',
    hint: 'check with a selfie, handled by Yoti',
  },
  {
    id: 'id-document',
    assurance: 'verified',
    ...commercial,
    label: 'Yoti',
    hint: 'check with an ID document, handled by Yoti',
  },
];

export type YotiMethod = 'digital-id' | 'age-estimation' | 'id-document';

/**
 * The session object per method: one threshold, nothing that returns an age
 * (spike 1B). Age estimation uses `estimationThreshold` (default 25), a buffer
 * above 18 for the estimate's error, as the Commission's guidelines on
 * Art. 28 DSA expect of estimation; the record still says 18.
 */
export function methodBody(
  method: YotiMethod,
  estimationThreshold = DEFAULT_ESTIMATION_THRESHOLD,
): Record<string, unknown> {
  switch (method) {
    case 'digital-id':
      return { digital_id: { allowed: true, threshold: 18, age_estimation_allowed: false } };
    case 'age-estimation':
      return {
        age_estimation: { allowed: true, threshold: estimationThreshold, level: 'PASSIVE' },
      };
    case 'id-document':
      return { doc_scan: { allowed: true, threshold: 18, level: 'PASSIVE' } };
  }
}

/** An attempt lives as long as a flow may (spec 3.3); Yoti's session as long. */
export const SESSION_SECONDS = 30 * 60;
const THRESHOLD = 18;
/** Age estimation passes only at this estimated age or above (a buffer for its error). */
export const DEFAULT_ESTIMATION_THRESHOLD = 25;
const MAX_BODY = 64 * 1024;

export const DEFAULT_API_URL = 'https://age.yoti.com/api/v1';
export const DEFAULT_SERVICE_URL = 'https://age.yoti.com';

export interface YotiConfig {
  /** Environment variable with the Yoti SDK id. */
  sdkIdEnv: string;
  /** Environment variable with the API key (the bearer token). */
  keyEnv: string;
  /** Environment variable with Yoti's published notification public key (PEM). */
  notificationKeyEnv: string;
  /** API base; default `https://age.yoti.com/api/v1`. */
  apiUrl?: string;
  /** Where the person is sent; default `https://age.yoti.com`. */
  serviceUrl?: string;
  /** How often returned attempts are read again while pending; default 3000 ms. */
  pollMs?: number;
  /** Threshold of `age-estimation`, 18 to 30; default 25 (a buffer for the estimate's error). */
  estimationThreshold?: number;
}

type Env = Record<string, string | undefined>;

function invalid(): never {
  throw new TypeError('invalid yoti configuration');
}

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;

function envValue(env: Env, name: unknown): string {
  if (typeof name !== 'string' || !ENV_NAME.test(name)) invalid();
  const v = env[name]?.trim();
  if (!v) invalid();
  return v;
}

function baseUrl(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid();
  }
  const loopback =
    url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopback) || url.search || url.hash) invalid();
  if (url.username || url.password) invalid();
  return url.href.replace(/\/+$/, '');
}

interface Parsed {
  sdkId: string;
  key: string;
  notificationKey: CryptoKey;
  apiUrl: string;
  serviceUrl: string;
  pollMs: number;
  estimationThreshold: number;
}

async function parseConfig(cfg: unknown, env: Env): Promise<Parsed> {
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) invalid();
  const {
    sdkIdEnv,
    keyEnv,
    notificationKeyEnv,
    apiUrl,
    serviceUrl,
    pollMs,
    estimationThreshold,
    costCap,
    ...rest
  } = cfg as Record<string, unknown>;
  if (Object.keys(rest).length > 0) invalid();
  // Every method is paid; the core refuses a profile naming one without a cap (spec 5.4).
  void costCap;
  const sdkId = envValue(env, sdkIdEnv);
  if (!/^[A-Za-z0-9_-]{14,40}$/.test(sdkId)) invalid();
  const key = envValue(env, keyEnv);
  if (/\s/.test(key) || key.length > 512) invalid();
  let notificationKey: CryptoKey;
  try {
    notificationKey = await importNotificationKey(envValue(env, notificationKeyEnv));
  } catch {
    invalid();
  }
  let poll = 3000;
  if (pollMs !== undefined) {
    if (typeof pollMs !== 'number' || !Number.isInteger(pollMs) || pollMs < 100 || pollMs > 60_000)
      invalid();
    poll = pollMs;
  }
  let estimation = DEFAULT_ESTIMATION_THRESHOLD;
  if (estimationThreshold !== undefined) {
    if (
      typeof estimationThreshold !== 'number' ||
      !Number.isInteger(estimationThreshold) ||
      estimationThreshold < 18 ||
      estimationThreshold > 30
    )
      invalid();
    estimation = estimationThreshold;
  }
  return {
    sdkId,
    key,
    notificationKey,
    apiUrl: baseUrl(apiUrl, DEFAULT_API_URL),
    serviceUrl: baseUrl(serviceUrl, DEFAULT_SERVICE_URL),
    pollMs: poll,
    estimationThreshold: estimation,
  };
}

const NOT_FOUND = () => new Response('Not Found\n', { status: 404 });
const OK = () => new Response('OK\n', { status: 200 });

/** Yoti's method names in a result, per method of ours. */
export const RESULT_METHOD: Record<YotiMethod, string> = {
  'digital-id': 'DIGITAL_ID',
  'age-estimation': 'AGE_ESTIMATION',
  'id-document': 'DOC_SCAN',
};
const KNOWN_RESULT_METHODS = new Set(Object.values(RESULT_METHOD));

/**
 * Maps a result read with the API key to a verdict; anything unexpected
 * fails closed. A failed age estimation is `failed`, not `not_adult`: an
 * estimate below the threshold does not show that the person is under 18,
 * so it must not block them (spec 3.1 step 9, 5.3); they may try another
 * method at once.
 */
export function verdictOf(
  result: unknown,
  reference: string,
  method: YotiMethod,
  estimationThreshold = DEFAULT_ESTIMATION_THRESHOLD,
): Verdict {
  const expected = method === 'age-estimation' ? estimationThreshold : THRESHOLD;
  if (typeof result !== 'object' || result === null) return 'failed';
  const r = result as Record<string, unknown>;
  if (r.type !== undefined && r.type !== 'OVER') return 'failed';
  if (r.reference_id !== undefined && r.reference_id !== reference) return 'failed';
  // Only the method we asked for; a known other one would carry the wrong assurance.
  if (
    typeof r.method === 'string' &&
    KNOWN_RESULT_METHODS.has(r.method) &&
    r.method !== RESULT_METHOD[method]
  ) {
    return 'failed';
  }
  switch (r.status) {
    case 'COMPLETE':
      // `age` is the threshold the person passed (type OVER); anything else is not ours.
      return r.age === expected ? 'adult' : 'failed';
    case 'FAIL':
      return method === 'age-estimation' ? 'failed' : 'not_adult';
    case 'ERROR':
    case 'CANCELLED':
    case 'EXPIRED':
      return 'failed';
    case 'PENDING':
    case 'IN_PROGRESS':
    case 'PROCESSING':
      return 'pending';
    default:
      return 'failed';
  }
}

export class YotiDriver implements Driver {
  readonly id = 'yoti';
  readonly methods = YOTI_METHODS;
  #ctx: DriverContext | null = null;
  #cfg: Parsed | null = null;
  readonly #attempts: Attempts;

  /** `env` holds the secrets the configuration names; `fetch` is for tests. */
  constructor(
    private readonly env: Env = process.env,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.#attempts = new Attempts(
      () => this.#context(),
      (a, ref) => this.#read(a, ref),
      () => {},
      () => this.#cfg?.pollMs ?? 3000,
    );
  }

  async configure(cfg: unknown, ctx: DriverContext): Promise<void> {
    this.#cfg = await parseConfig(cfg, this.env);
    this.#ctx = ctx;
    this.#attempts.setReturnUrl(flowReturnUrl(ctx));
  }

  routes(r: DriverRouter): void {
    r.get('/return', (req) => this.#attempts.onReturn(req));
    r.post('/notify', (req) => this.#notify(req));
  }

  #context(): DriverContext {
    if (!this.#ctx) throw new TypeError('yoti driver not configured');
    return this.#ctx;
  }

  #config(): Parsed {
    if (!this.#cfg) throw new TypeError('yoti driver not configured');
    return this.#cfg;
  }

  #headers(): Record<string, string> {
    const c = this.#config();
    return {
      authorization: `Bearer ${c.key}`,
      'yoti-sdk-id': c.sdkId,
      'content-type': 'application/json',
      accept: 'application/json',
    };
  }

  async start(flow: FlowHandle, method: string): Promise<Handover> {
    const ctx = this.#context();
    const c = this.#config();
    if (method !== 'digital-id' && method !== 'age-estimation' && method !== 'id-document') {
      throw new TypeError('unknown yoti method');
    }
    // Not ZKP, not double-blind as declared; the loader refuses such profiles, this is the backstop.
    if (flow.requires.zkp || flow.requires.doubleBlind) {
      throw new TypeError('method does not meet the profile');
    }
    const reference = randomReference();
    const back = ctx.publicUrl('/return');
    const notify = ctx.publicUrl('/notify');
    const body = {
      type: 'OVER',
      ...methodBody(method, c.estimationThreshold),
      ttl: SESSION_SECONDS,
      reference_id: reference,
      callback: { url: back, auto: true },
      cancel_url: back,
      // Yoti posts notifications to https only; a loopback development server reads on return.
      ...(notify.startsWith('https://') ? { notification_url: notify } : {}),
    };
    const res = await this.fetcher(`${c.apiUrl}/sessions`, {
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) throw new TypeError('yoti session not created');
    const created = (await res.json()) as { id?: unknown };
    const session = created?.id;
    if (typeof session !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(session)) {
      throw new TypeError('yoti session not created');
    }
    this.#attempts.add(reference, {
      session,
      method,
      returnUrl: flow.returnUrl,
      until: ctx.clock.now() + SESSION_SECONDS * 1000,
    });
    const url = new URL(c.serviceUrl);
    url.searchParams.set('sessionId', session);
    url.searchParams.set('sdkId', c.sdkId);
    return { kind: 'redirect', url: url.href, reference };
  }

  async #read(a: Attempt, reference: string): Promise<Verdict> {
    const c = this.#config();
    const res = await this.fetcher(`${c.apiUrl}/sessions/${encodeURIComponent(a.session)}/result`, {
      headers: this.#headers(),
      redirect: 'error',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status === 404) return 'failed';
    if (!res.ok) throw new TypeError('yoti unavailable');
    return verdictOf(
      await res.json(),
      reference,
      a.method as YotiMethod,
      c.estimationThreshold,
    );
  }

  /**
   * Yoti's notification: verified against Yoti's public key, then only a
   * trigger to read the result. An unauthenticated one changes nothing.
   */
  async #notify(req: Request): Promise<Response> {
    const text = await readBody(req, MAX_BODY);
    if (text === null) return NOT_FOUND();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return NOT_FOUND();
    }
    if (!(await verifyNotification(this.#config().notificationKey, body))) return NOT_FOUND();
    const n = body as Record<string, unknown>;
    const ref = typeof n.reference_id === 'string' ? n.reference_id : undefined;
    const a = ref ? this.#attempts.get(ref) : undefined;
    // The notification must name the session we opened for that reference (`session_key`, `id`).
    const named = [n.session_key, n.id].filter((x) => x !== undefined);
    if (ref && a && named.every((x) => x === a.session)) {
      await this.#attempts.settle(ref);
    }
    // Authenticated: Yoti stops retrying, whether or not the attempt is still ours.
    return OK();
  }

  cancel(reference: string): void {
    this.#attempts.cancel(reference);
  }

  /** One poll round; for tests. */
  pollOnce(): Promise<void> {
    return this.#attempts.pollOnce();
  }

  /** Open attempts; for tests. */
  get openAttempts(): number {
    return this.#attempts.size;
  }
}

export function createYotiDriver(env: Env = process.env): Driver {
  return new YotiDriver(env);
}
