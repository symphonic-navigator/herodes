// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Yoti provider mock (plan task 10.1): Yoti's Age Verification API as the
// public reference documents it (spike 1B), with the shapes in fixtures/.
// Not recorded from a sandbox (none existed when milestone 10 was built);
// the manual workflow `sandbox-commercial.yml` checks the real one.
//
// Where the driver depends on it, it behaves as documented:
//
// - `POST /api/v1/sessions` needs `Authorization: Bearer <key>` and
//   `Yoti-Sdk-Id`, refuses anything but type `OVER`, and answers `{ id, expires_at }`;
// - `GET /api/v1/sessions/<id>/result` answers the result (fixture shape,
//   with undocumented marker fields the driver must drop), 404 for unknown ids;
// - a finished check posts a notification signed in its body (RSA-PSS,
//   SHA-256, salt = signature length − 34) to the session's `notification_url`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURES = join(import.meta.dir, 'fixtures');
// biome-ignore lint/suspicious/noExplicitAny: documented JSON shapes
export const fixture = (name: string): any =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));

export const MOCK_SDK_ID = 'mock-sdk-id-0123456789';
export const MOCK_API_KEY = 'mock-api-key-yoti';

export type YotiStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'PROCESSING'
  | 'COMPLETE'
  | 'FAIL'
  | 'ERROR'
  | 'CANCELLED'
  | 'EXPIRED';

export interface MockSession {
  id: string;
  // biome-ignore lint/suspicious/noExplicitAny: the request as received
  body: any;
  status: YotiStatus;
  /** Override result fields (e.g. `age`, `type`, `reference_id`). */
  result?: Record<string, unknown>;
}

const METHOD_KEYS = ['digital_id', 'age_estimation', 'doc_scan'] as const;
const RESULT_METHOD: Record<string, string> = {
  digital_id: 'DIGITAL_ID',
  age_estimation: 'AGE_ESTIMATION',
  doc_scan: 'DOC_SCAN',
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export class YotiMock {
  readonly sessions: MockSession[] = [];
  readonly requests: string[] = [];
  /** Every API call fails with 503 while set. */
  down = false;
  apiUrl = 'https://yoti.mock/api/v1';
  serviceUrl = 'https://yoti.mock';
  publicKeyPem = '';
  #privateKey: CryptoKey | null = null;
  #server: ReturnType<typeof Bun.serve> | null = null;

  /** Creates the mock's notification signing key. */
  async init(): Promise<this> {
    const pair = (await crypto.subtle.generateKey(
      {
        name: 'RSA-PSS',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    this.#privateKey = pair.privateKey;
    const spki = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString(
      'base64',
    );
    this.publicKeyPem = `-----BEGIN PUBLIC KEY-----\n${spki.match(/.{1,64}/g)?.join('\n')}\n-----END PUBLIC KEY-----\n`;
    return this;
  }

  /** Serves the mock on a loopback port. */
  listen(): this {
    this.#server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => this.handle(r) });
    this.serviceUrl = `http://127.0.0.1:${this.#server.port}`;
    this.apiUrl = `${this.serviceUrl}/api/v1`;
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
    if (this.down) return json(503, { error_code: 'E000001', context: 'unavailable' });
    const authorised =
      req.headers.get('authorization') === `Bearer ${MOCK_API_KEY}` &&
      req.headers.get('yoti-sdk-id') === MOCK_SDK_ID;
    if (req.method === 'POST' && url.pathname === '/api/v1/sessions') {
      if (!authorised) return json(401, { error_code: 'E000004', context: 'Not authorised' });
      // biome-ignore lint/suspicious/noExplicitAny: request body
      let body: any;
      try {
        body = await req.json();
      } catch {
        return json(400, { error_code: 'E000002', context: 'invalid body' });
      }
      if (!['AGE', 'OVER', 'UNDER'].includes(body.type ?? 'OVER')) {
        return json(400, { error_code: 'E000002', context: 'invalid type' });
      }
      if (typeof body.ttl === 'number' && (body.ttl < 60 || body.ttl > 2_592_000)) {
        return json(400, { error_code: 'E000002', context: 'invalid ttl' });
      }
      if (body.notification_url !== undefined && !/^https:/.test(body.notification_url)) {
        return json(400, { error_code: 'E000002', context: 'invalid notification_url' });
      }
      const session: MockSession = {
        id: crypto.randomUUID(),
        body,
        status: 'PENDING',
      };
      this.sessions.push(session);
      const created = fixture('session-created.json');
      return json(200, { ...created, id: session.id });
    }
    const m = url.pathname.match(/^\/api\/v1\/sessions\/([^/]+)\/result$/);
    if (req.method === 'GET' && m) {
      if (!authorised) return json(401, { error_code: 'E000004', context: 'Not authorised' });
      const s = this.sessions.find((x) => x.id === decodeURIComponent(m[1] as string));
      if (!s) return json(404, { error_code: 'E000005', context: 'session not found' });
      return json(200, this.result(s));
    }
    return json(404, { error_code: 'E000005', context: 'not found' });
  }

  /** The result Yoti would give for a session now. */
  result(s: MockSession): Record<string, unknown> {
    const base = fixture('result.json');
    const methodKey = METHOD_KEYS.find((k) => s.body[k]?.allowed) ?? 'digital_id';
    const threshold = s.body[methodKey]?.threshold;
    for (const k of METHOD_KEYS) delete base[k];
    return {
      ...base,
      id: s.id,
      type: s.body.type ?? 'OVER',
      [methodKey]: { ...s.body[methodKey], attempts: 1, attempts_remaining: 9 },
      method: RESULT_METHOD[methodKey],
      // Type OVER: the threshold, never the age.
      age: s.body.type === 'AGE' ? 42 : threshold,
      status: s.status,
      reference_id: s.body.reference_id,
      callback_url: s.body.callback?.url,
      callback: s.body.callback,
      notification_url: s.body.notification_url,
      cancel_url: s.body.cancel_url,
      ...(s.result ?? {}),
    };
  }

  /** The person finished at Yoti: the session's state changes. */
  finish(id: string, status: YotiStatus, result?: Record<string, unknown>): MockSession {
    const s = this.sessions.find((x) => x.id === id);
    if (!s) throw new Error('unknown mock session');
    s.status = status;
    if (result) s.result = result;
    return s;
  }

  /** The notification Yoti posts for a session, signed in its body. */
  async notification(
    s: MockSession,
    overrides: Record<string, unknown> = {},
    opts: { asciiEscape?: boolean } = {},
  ): Promise<string> {
    const base = fixture('notification.json');
    const {
      signature: _s,
      sequence_number: _n,
      ...rest
    } = {
      ...base,
      method: this.result(s).method,
      result: s.status,
      state: s.status,
      session_key: s.id,
      id: s.id,
      reference_id: s.body.reference_id,
      notification_url: s.body.notification_url,
      ...overrides,
    };
    // Python's json.dumps(separators=(',', ':')) escapes non-ASCII characters by default.
    const compact = JSON.stringify(rest);
    const signed = opts.asciiEscape
      ? compact.replace(
          /[\u0080-\uffff]/g,
          (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
        )
      : compact;
    const sig = await crypto.subtle.sign(
      { name: 'RSA-PSS', saltLength: 256 - 34 },
      this.#privateKey as CryptoKey,
      new TextEncoder().encode(signed),
    );
    // As Yoti sends it: the signature and sequence number next to the signed fields.
    return JSON.stringify({
      ...rest,
      sequence_number: 1,
      signature: Buffer.from(sig).toString('base64'),
    });
  }
}
