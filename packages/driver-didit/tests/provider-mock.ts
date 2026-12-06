// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Didit provider mock (plan task 10.2): Didit's v3 session API as the
// public reference documents it (spike 1B), with the shapes in fixtures/.
// Not recorded from a sandbox (none existed when milestone 10 was built);
// the manual workflow `sandbox-commercial.yml` checks the real one. The
// workflow object is a guess (fixtures/README.md).
//
// Where the driver depends on it, it behaves as documented:
//
// - every call needs `x-api-key`; a wrong key is 403 (never 401);
// - `POST /v3/session/` needs a known `workflow_id` and answers 201;
// - `GET /v3/session/<id>/decision/` answers the decision, 404 for unknown ids;
// - `DELETE /v3/session/<id>/delete/` deletes;
// - webhooks are signed with HMAC-SHA256 hex: `X-Signature-V2` over the
//   sorted compact JSON, `X-Signature` over the raw body, `X-Timestamp`.

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURES = join(import.meta.dir, 'fixtures');
// biome-ignore lint/suspicious/noExplicitAny: documented JSON shapes
export const fixture = (name: string): any =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));

export const MOCK_API_KEY = 'mock-api-key-didit';
export const MOCK_WEBHOOK_SECRET = 'mock-webhook-secret-didit';
export const ID_DOCUMENT_WORKFLOW = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
export const AGE_ESTIMATION_WORKFLOW = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
export const KYC_WORKFLOW = 'cccccccc-dddd-4eee-8fff-000000000000';

export type DiditStatus =
  | 'Not Started'
  | 'In Progress'
  | 'Awaiting User'
  | 'In Review'
  | 'Approved'
  | 'Declined'
  | 'Resubmitted'
  | 'Expired'
  | 'Kyc Expired'
  | 'Abandoned';

export interface MockSession {
  id: string;
  // biome-ignore lint/suspicious/noExplicitAny: the request as received
  body: any;
  status: DiditStatus;
  /** The decision is that of an ordinary workflow, with evidence. */
  evidence?: boolean;
  result?: Record<string, unknown>;
  deleted?: boolean;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Didit's canonical form, written independently of the driver's. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const hmac = (secret: string, data: string) =>
  createHmac('sha256', secret).update(data, 'utf8').digest('hex');

export class DiditMock {
  readonly sessions: MockSession[] = [];
  readonly requests: string[] = [];
  /** Workflow objects by id. */
  readonly workflows = new Map<string, Record<string, unknown>>();
  down = false;
  apiUrl = 'https://didit.mock';
  #server: ReturnType<typeof Bun.serve> | null = null;

  constructor() {
    const base = fixture('workflow.json');
    this.workflows.set(ID_DOCUMENT_WORKFLOW, { ...base, uuid: ID_DOCUMENT_WORKFLOW });
    this.workflows.set(AGE_ESTIMATION_WORKFLOW, {
      ...base,
      uuid: AGE_ESTIMATION_WORKFLOW,
      template: 'Age Estimation (ISO/IEC 27566-1)',
      // The driver's default estimation threshold (a buffer above 18).
      age_threshold: 25,
    });
    this.workflows.set(KYC_WORKFLOW, {
      uuid: KYC_WORKFLOW,
      workflow_label: 'KYC',
      template: 'KYC',
      features: ['ID_VERIFICATION', 'LIVENESS', 'FACE_MATCH'],
    });
  }

  listen(): this {
    this.#server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => this.handle(r) });
    this.apiUrl = `http://127.0.0.1:${this.#server.port}`;
    return this;
  }

  stop(): void {
    this.#server?.stop(true);
  }

  readonly fetch = ((input: string | URL | Request, init?: RequestInit) =>
    this.handle(new Request(input, init))) as typeof fetch;

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    this.requests.push(`${req.method} ${url.pathname}`);
    if (this.down) return json(503, { detail: 'unavailable' });
    if (req.headers.get('x-api-key') !== MOCK_API_KEY) {
      return json(403, { detail: 'You do not have permission to perform this action.' });
    }
    let m = url.pathname.match(/^\/v3\/workflows\/([^/]+)\/$/);
    if (req.method === 'GET' && m) {
      const w = this.workflows.get(m[1] as string);
      return w ? json(200, w) : json(404, { detail: 'Not found.' });
    }
    if (req.method === 'POST' && url.pathname === '/v3/session/') {
      // biome-ignore lint/suspicious/noExplicitAny: request body
      let body: any;
      try {
        body = await req.json();
      } catch {
        return json(400, { detail: 'invalid body' });
      }
      if (typeof body.workflow_id !== 'string' || !this.workflows.has(body.workflow_id)) {
        return json(400, { workflow_id: ['invalid'] });
      }
      const s: MockSession = { id: crypto.randomUUID(), body, status: 'Not Started' };
      this.sessions.push(s);
      const created = fixture('session-created.json');
      const token = s.id.slice(0, 12);
      return json(201, {
        ...created,
        session_id: s.id,
        session_token: token,
        url: `https://verify.didit.me/en/session/${token}`,
        vendor_data: body.vendor_data ?? null,
        workflow_id: body.workflow_id,
        callback: body.callback ?? null,
      });
    }
    m = url.pathname.match(/^\/v3\/session\/([^/]+)\/decision\/$/);
    if (req.method === 'GET' && m) {
      const s = this.find(m[1] as string);
      return s && !s.deleted ? json(200, this.decision(s)) : json(404, { detail: 'Not found.' });
    }
    m = url.pathname.match(/^\/v3\/session\/([^/]+)\/delete\/$/);
    if (req.method === 'DELETE' && m) {
      const s = this.find(m[1] as string);
      if (!s || s.deleted) return json(404, { detail: 'Not found.' });
      s.deleted = true;
      return json(200, { session_id: s.id, face_retention_outcome: 'none' });
    }
    return json(404, { detail: 'Not found.' });
  }

  find(id: string): MockSession | undefined {
    return this.sessions.find((s) => s.id === id);
  }

  decision(s: MockSession): Record<string, unknown> {
    const base = fixture(s.evidence ? 'decision-evidence.json' : 'decision.json');
    return {
      ...base,
      session_id: s.id,
      status: s.status,
      workflow_id: s.body.workflow_id,
      vendor_data: s.body.vendor_data ?? null,
      callback: s.body.callback ?? null,
      ...(s.result ?? {}),
    };
  }

  finish(
    id: string,
    status: DiditStatus,
    opts: { evidence?: boolean; result?: Record<string, unknown> } = {},
  ): MockSession {
    const s = this.find(id);
    if (!s) throw new Error('unknown mock session');
    s.status = status;
    if (opts.evidence) s.evidence = true;
    if (opts.result) s.result = opts.result;
    return s;
  }

  /** The webhook Didit sends for a session: raw body and headers. */
  webhook(
    s: MockSession,
    opts: { nowSeconds: number; secret?: string; overrides?: Record<string, unknown> },
  ): { body: string; headers: Record<string, string> } {
    const base = fixture('webhook.json');
    const payload = {
      ...base,
      timestamp: opts.nowSeconds,
      created_at: opts.nowSeconds,
      session_id: s.id,
      status: s.status,
      workflow_id: s.body.workflow_id,
      vendor_data: s.body.vendor_data ?? null,
      decision: { session_id: s.id, status: s.status, score: 100.0 },
      ...(opts.overrides ?? {}),
    };
    // Pretty-printed, as a raw body may be: V2 must not depend on the whitespace.
    const body = JSON.stringify(payload, null, 1);
    const secret = opts.secret ?? MOCK_WEBHOOK_SECRET;
    return {
      body,
      headers: {
        'content-type': 'application/json',
        'x-signature-v2': hmac(secret, canonical(payload)),
        'x-signature': hmac(secret, body),
        'x-timestamp': String(opts.nowSeconds),
        'user-agent': 'DiditWebhook/2.0 +https://didit.me',
      },
    };
  }
}
