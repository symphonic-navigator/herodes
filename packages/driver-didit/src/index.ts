// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The didit driver (spec 6.5, spike 1B in docs/findings/yoti-didit.md):
// Didit's ISO/IEC 27566-1 age workflows, hosted flow by redirect.
//
// Only the ISO/IEC 27566-1 templates are accepted (see workflow.ts): their
// decision carries the age decision and nothing else. `configure()` reads
// each configured workflow from Didit and refuses to start unless it is the
// template of its method with threshold 18. Didit's webhook is signed with
// HMAC-SHA256 (`X-Signature-V2` over the sorted compact JSON, or
// `X-Signature` over the raw body) and timestamped (`X-Timestamp`, 300 s);
// it is only a trigger, and the decision is then read by session id with the
// API key. Once an attempt has ended, its Didit session is deleted
// (`privacy_erasure`), unless `deleteSessions: false`.
//
//   Approved                           → adult
//   Declined                           → not_adult (age estimation: failed)
//   Abandoned, Expired, Kyc Expired    → failed
//   Not Started, In Progress, Awaiting User, In Review, Resubmitted → still waiting
//   any evidence in the decision       → failed
//
// Built against Didit's public API reference without a sandbox application:
// the provider mock in tests/ follows the documented shapes. See the README.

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
import { verifyWebhook } from './signature.js';
import { type DiditMethod, hasEvidence, isIsoAgeTemplate } from './workflow.js';

export { canonicalJson, verifyWebhook, WEBHOOK_SKEW_SECONDS } from './signature.js';
export { type DiditMethod, hasEvidence, isIsoAgeTemplate, TEMPLATE } from './workflow.js';

// The label is the provider: the hand-over and waiting pages name it (docs/copy.md).
const commercial = { paid: true, euCertified: false, zkp: false, doubleBlind: false } as const;

export const DIDIT_METHODS: readonly MethodDescriptor[] = [
  {
    id: 'id-document',
    assurance: 'verified',
    ...commercial,
    label: 'Didit',
    hint: 'check with an ID document, handled by Didit',
  },
  {
    id: 'age-estimation',
    assurance: 'estimated',
    ...commercial,
    label: 'Didit',
    hint: 'check with a selfie, handled by Didit',
  },
];

/** An attempt lives as long as a flow may (spec 3.3). Didit's minimum session lifetime is longer. */
export const SESSION_SECONDS = 30 * 60;
const MAX_BODY = 256 * 1024;

export const DEFAULT_API_URL = 'https://verification.didit.me';

export interface DiditConfig {
  /** Environment variable with the API key (`x-api-key`). */
  keyEnv: string;
  /** Environment variable with the webhook destination's shared secret. */
  webhookSecretEnv: string;
  /** Workflow id per method; at least one. Each must be the method's ISO/IEC 27566-1 template. */
  workflows: Partial<Record<DiditMethod, string>>;
  /** API base; default `https://verification.didit.me`. */
  apiUrl?: string;
  /** Delete the Didit session once the attempt has ended; default true. */
  deleteSessions?: boolean;
  /** How often returned attempts are read again while pending; default 3000 ms. */
  pollMs?: number;
  /**
   * The threshold the `age-estimation` workflow must have, 18 to 30; default 25
   * (a buffer above 18 for the estimate's error). Set it in Didit's console too.
   */
  estimationThreshold?: number;
}

/** Age estimation must use a buffer above 18 for its error (Commission guidelines on Art. 28 DSA). */
export const DEFAULT_ESTIMATION_THRESHOLD = 25;

type Env = Record<string, string | undefined>;

function invalid(): never {
  throw new TypeError('invalid didit configuration');
}

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function envValue(env: Env, name: unknown): string {
  if (typeof name !== 'string' || !ENV_NAME.test(name)) invalid();
  const v = env[name]?.trim();
  if (!v || /\s/.test(v) || v.length > 512) invalid();
  return v;
}

function baseUrl(value: unknown): string {
  if (value === undefined) return DEFAULT_API_URL;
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
  key: string;
  secret: string;
  workflows: Partial<Record<DiditMethod, string>>;
  apiUrl: string;
  deleteSessions: boolean;
  pollMs: number;
  estimationThreshold: number;
}

function parseConfig(cfg: unknown, env: Env): Parsed {
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) invalid();
  const {
    keyEnv,
    webhookSecretEnv,
    workflows,
    apiUrl,
    deleteSessions,
    pollMs,
    estimationThreshold,
    costCap,
    ...rest
  } = cfg as Record<string, unknown>;
  if (Object.keys(rest).length > 0) invalid();
  // Every method is paid; the core refuses a profile naming one without a cap (spec 5.4).
  void costCap;
  if (typeof workflows !== 'object' || workflows === null || Array.isArray(workflows)) invalid();
  const wf: Partial<Record<DiditMethod, string>> = {};
  for (const [k, v] of Object.entries(workflows)) {
    if (k !== 'id-document' && k !== 'age-estimation') invalid();
    if (typeof v !== 'string' || !UUID.test(v)) invalid();
    wf[k] = v.toLowerCase();
  }
  if (Object.keys(wf).length === 0) invalid();
  if (deleteSessions !== undefined && typeof deleteSessions !== 'boolean') invalid();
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
    key: envValue(env, keyEnv),
    secret: envValue(env, webhookSecretEnv),
    workflows: wf,
    apiUrl: baseUrl(apiUrl),
    deleteSessions: deleteSessions ?? true,
    pollMs: poll,
    estimationThreshold: estimation,
  };
}

const NOT_FOUND = () => new Response('Not Found\n', { status: 404 });
const OK = () => new Response('OK\n', { status: 200 });

/**
 * Maps a decision read with the API key to a verdict. Anything that is not
 * the decision of our session, of the workflow we chose, without evidence,
 * fails closed.
 */
export function verdictOf(
  decision: unknown,
  expected: { session: string; reference: string; workflow: string; method: DiditMethod },
): Verdict {
  if (typeof decision !== 'object' || decision === null || Array.isArray(decision)) {
    return 'failed';
  }
  const d = decision as Record<string, unknown>;
  if (d.session_id !== expected.session) return 'failed';
  if (d.vendor_data !== undefined && d.vendor_data !== null && d.vendor_data !== expected.reference)
    return 'failed';
  if (
    typeof d.workflow_id === 'string' &&
    d.workflow_id.toLowerCase() !== expected.workflow.toLowerCase()
  )
    return 'failed';
  if (hasEvidence(d)) return 'failed';
  const status = typeof d.status === 'string' ? d.status.toLowerCase() : '';
  switch (status) {
    case 'approved':
      return 'adult';
    case 'declined':
      // An estimate below the threshold does not show that the person is under
      // 18, so it must not block them (spec 3.1 step 9, 5.3).
      return expected.method === 'age-estimation' ? 'failed' : 'not_adult';
    case 'abandoned':
    case 'expired':
    case 'kyc expired':
      return 'failed';
    case 'not started':
    case 'in progress':
    case 'awaiting user':
    case 'in review':
    case 'resubmitted':
      return 'pending';
    default:
      return 'failed';
  }
}

export class DiditDriver implements Driver {
  readonly id = 'didit';
  readonly methods = DIDIT_METHODS;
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
      (a) => this.#ended(a),
      () => this.#cfg?.pollMs ?? 3000,
    );
  }

  async configure(cfg: unknown, ctx: DriverContext): Promise<void> {
    const c = parseConfig(cfg, this.env);
    // Fail closed: each workflow must be its method's ISO/IEC 27566-1 template,
    // threshold 18 (age estimation: `estimationThreshold`). A workflow Didit shows to be anything else refuses the
    // start. One Didit cannot be asked about now (down, timeout) is checked
    // again before its first session instead, so a Didit outage does not keep
    // the whole server (and every other tenant) down; no session is created
    // with it until the check has passed.
    for (const [method, id] of Object.entries(c.workflows) as Array<[DiditMethod, string]>) {
      const check = await this.#checkWorkflow(c, method, id);
      if (check === 'refused') invalid();
      if (check === 'unreachable') this.#unchecked.add(method);
    }
    this.#cfg = c;
    this.#ctx = ctx;
    this.#attempts.setReturnUrl(flowReturnUrl(ctx));
  }

  async #checkWorkflow(
    c: Parsed,
    method: DiditMethod,
    id: string,
  ): Promise<'ok' | 'refused' | 'unreachable'> {
    let res: Response;
    try {
      res = await this.fetcher(`${c.apiUrl}/v3/workflows/${id}/`, {
        headers: { 'x-api-key': c.key, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch {
      return 'unreachable';
    }
    if (res.status >= 500 || res.status === 429) return 'unreachable';
    if (!res.ok) return 'refused';
    let workflow: unknown;
    try {
      workflow = await res.json();
    } catch {
      return 'refused';
    }
    const threshold = method === 'age-estimation' ? c.estimationThreshold : 18;
    return isIsoAgeTemplate(workflow, id, method, threshold) ? 'ok' : 'refused';
  }

  /** Workflows not checked at start because Didit could not be reached. */
  readonly #unchecked = new Set<DiditMethod>();
  /** Workflows Didit showed, after the start, not to be ISO templates. */
  readonly #refused = new Set<DiditMethod>();

  /** Workflows still to be checked; for tests. */
  get uncheckedWorkflows(): number {
    return this.#unchecked.size;
  }

  routes(r: DriverRouter): void {
    r.get('/return', (req) => this.#attempts.onReturn(req));
    r.post('/webhook', (req) => this.#webhook(req));
  }

  #context(): DriverContext {
    if (!this.#ctx) throw new TypeError('didit driver not configured');
    return this.#ctx;
  }

  #config(): Parsed {
    if (!this.#cfg) throw new TypeError('didit driver not configured');
    return this.#cfg;
  }

  #headers(): Record<string, string> {
    return {
      'x-api-key': this.#config().key,
      'content-type': 'application/json',
      accept: 'application/json',
    };
  }

  async start(flow: FlowHandle, method: string): Promise<Handover> {
    const ctx = this.#context();
    const c = this.#config();
    if (method !== 'id-document' && method !== 'age-estimation') {
      throw new TypeError('unknown didit method');
    }
    const workflow = c.workflows[method];
    if (!workflow || this.#refused.has(method)) throw new TypeError('didit method not available');
    if (this.#unchecked.has(method)) {
      const check = await this.#checkWorkflow(c, method, workflow);
      if (check === 'refused') this.#refused.add(method);
      if (check !== 'ok') throw new TypeError('didit workflow not checked');
      this.#unchecked.delete(method);
    }
    // Not ZKP, not double-blind; the loader refuses such profiles, this is the backstop.
    if (flow.requires.zkp || flow.requires.doubleBlind) {
      throw new TypeError('method does not meet the profile');
    }
    const reference = randomReference();
    const res = await this.fetcher(`${c.apiUrl}/v3/session/`, {
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify({
        workflow_id: workflow,
        vendor_data: reference,
        callback: ctx.publicUrl('/return'),
        callback_method: 'initiator',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status !== 201 && res.status !== 200) throw new TypeError('didit session not created');
    const created = (await res.json()) as { session_id?: unknown; url?: unknown };
    const session = created?.session_id;
    const url = created?.url;
    if (typeof session !== 'string' || !UUID.test(session)) {
      throw new TypeError('didit session not created');
    }
    if (typeof url !== 'string' || url.length > 2048)
      throw new TypeError('didit session not created');
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new TypeError('didit session not created');
    }
    // Didit's own pages only (verify.didit.me); a loopback API (tests) may hand over to loopback.
    const didit =
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'didit.me' || parsed.hostname.endsWith('.didit.me'));
    const loopback =
      new URL(c.apiUrl).protocol === 'http:' &&
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1';
    if (!didit && !loopback) throw new TypeError('didit session not created');
    if (parsed.username || parsed.password) throw new TypeError('didit session not created');
    this.#attempts.add(reference, {
      session: session.toLowerCase(),
      method,
      returnUrl: flow.returnUrl,
      until: ctx.clock.now() + SESSION_SECONDS * 1000,
    });
    return { kind: 'redirect', url: parsed.href, reference };
  }

  async #read(a: Attempt, reference: string): Promise<Verdict> {
    const c = this.#config();
    const res = await this.fetcher(`${c.apiUrl}/v3/session/${a.session}/decision/`, {
      headers: this.#headers(),
      redirect: 'error',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status === 404) return 'failed';
    if (!res.ok) throw new TypeError('didit unavailable');
    const decision = (await res.json()) as Record<string, unknown> | null;
    if (decision && typeof decision.session_id === 'string') {
      decision.session_id = decision.session_id.toLowerCase();
    }
    return verdictOf(decision, {
      session: a.session,
      reference,
      workflow: c.workflows[a.method as DiditMethod] ?? '',
      method: a.method as DiditMethod,
    });
  }

  /** The attempt has ended: the session at Didit goes too (best effort). */
  #ended(a: Attempt): void {
    const c = this.#cfg;
    if (!c?.deleteSessions) return;
    this.fetcher(`${c.apiUrl}/v3/session/${a.session}/delete/`, {
      method: 'DELETE',
      headers: this.#headers(),
      body: JSON.stringify({ deletion_instruction: 'privacy_erasure' }),
      redirect: 'error',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })
      .then((r) => r.body?.cancel())
      .catch(() => {});
  }

  /**
   * Didit's webhook: signature and timestamp checked with the shared secret,
   * then only a trigger to read the decision. An unauthenticated one changes nothing.
   */
  async #webhook(req: Request): Promise<Response> {
    const ctx = this.#context();
    const raw = await readBody(req, MAX_BODY);
    if (raw === null) return NOT_FOUND();
    const ok = verifyWebhook(this.#config().secret, raw, req.headers, ctx.clock.now() / 1000);
    if (!ok) return NOT_FOUND();
    const body = ok.body as Record<string, unknown>;
    const session = typeof body.session_id === 'string' ? body.session_id.toLowerCase() : '';
    const ref = session ? this.#attempts.bySession(session) : undefined;
    if (ref && (body.vendor_data === undefined || body.vendor_data === ref)) {
      await this.#attempts.settle(ref);
    }
    // Authenticated: Didit stops retrying, whether or not the attempt is still ours.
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

export function createDiditDriver(env: Env = process.env): Driver {
  return new DiditDriver(env);
}
