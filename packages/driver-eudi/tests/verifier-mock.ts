// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The recorded verifier mock (plan task 9.1): the internal API of the
// verifier sidecar, with the shapes recorded from spike 1A
// (tests/fixtures/*.json), plus a test wallet. It behaves as the sidecar
// does where the driver depends on it:
//
// - it validates the DCQL query and refuses a redirect template without
//   `{RESPONSE_CODE}`;
// - a wallet presentation whose nonce or audience does not match the
//   transaction is refused, and the transaction stays unanswered (S4);
// - a transaction with a redirect template is read only with its
//   `response_code`; one without is polled;
// - 400 while nothing was submitted, 404 for unknown transactions;
// - `alwaysAccept` adds `trust_info` to every response, as the sidecar's
//   always-accept mode does.
//
// Used by the driver tests and, as a real HTTP server on loopback, by the
// browser test e2e/tests/wallet.test.ts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CborValue } from '../src/cbor.js';
import { ATTESTATION, type EudiMethod } from '../src/dcql.js';
import { deviceResponse } from './cbor-encode.js';

const FIXTURES = join(import.meta.dir, 'fixtures');
// biome-ignore lint/suspicious/noExplicitAny: recorded JSON shapes
const fixture = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
const INIT_SHAPE = fixture('init-transaction.json');
const RESPONSE_SHAPE = fixture('wallet-response.json');

export const MOCK_CLIENT_ID = INIT_SHAPE.client_id as string;

export interface MockTransaction {
  id: string;
  requestId: string;
  requestUri: string;
  nonce: string;
  docType: string;
  template?: string;
  // biome-ignore lint/suspicious/noExplicitAny: the request as received
  body: any;
  response?: Record<string, unknown>;
  responseCode?: string;
}

export interface WalletAnswer {
  /** The value of `age_over_18`; omit to leave the element out. */
  ageOver18?: CborValue;
  /** What the wallet signed over; defaults to the transaction's. */
  nonce?: string;
  audience?: string;
  docType?: string;
  extra?: Record<string, CborValue>;
  documents?: number;
  /** A wallet error instead of a presentation, e.g. `access_denied`. */
  error?: string;
  /** Replace the whole response body (to test shapes the sidecar should never produce). */
  raw?: Record<string, unknown>;
}

const id = () => Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString('base64url');

export class VerifierMock {
  readonly transactions: MockTransaction[] = [];
  /** Requests the mock received: method and path with query. */
  readonly requests: string[] = [];
  alwaysAccept = false;
  /** Makes every API call fail with 503 while set. */
  down = false;
  #server: ReturnType<typeof Bun.serve> | null = null;
  url = 'http://verifier.internal:8080';

  constructor(private readonly publicUrl = 'https://age.example.org/verifier') {}

  /** Serves the mock on a loopback port (for the browser test). */
  listen(): this {
    this.#server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => this.handle(r) });
    this.url = `http://127.0.0.1:${this.#server.port}`;
    return this;
  }

  stop(): void {
    this.#server?.stop(true);
  }

  /** A `fetch` that reaches the mock without a network. */
  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    this.handle(new Request(input, init))) as typeof fetch;

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    this.requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (this.down) return new Response(null, { status: 503 });
    if (req.method === 'POST' && url.pathname === '/ui/presentations') return this.#init(req);
    const m = url.pathname.match(/^\/ui\/presentations\/([^/]+)$/);
    if (req.method === 'GET' && m) {
      return this.#result(m[1] as string, url.searchParams.get('response_code'));
    }
    return new Response(null, { status: 404 });
  }

  async #init(req: Request): Promise<Response> {
    // biome-ignore lint/suspicious/noExplicitAny: request body
    let body: any;
    try {
      body = await req.json();
    } catch {
      return new Response(null, { status: 400 });
    }
    const creds = body?.dcql_query?.credentials;
    const template = body?.wallet_response_redirect_uri_template;
    if (
      !Array.isArray(creds) ||
      creds.length !== 1 ||
      creds[0].format !== 'mso_mdoc' ||
      typeof body.nonce !== 'string' ||
      body.nonce === '' ||
      (template !== undefined && !String(template).includes('{RESPONSE_CODE}'))
    ) {
      return new Response(JSON.stringify({ error: 'InvalidRequest' }), { status: 400 });
    }
    const requestId = id();
    const tx: MockTransaction = {
      id: id(),
      requestId,
      requestUri: `${this.publicUrl}/wallet/request.jwt/${requestId}`,
      nonce: body.nonce,
      docType: creds[0].meta?.doctype_value,
      ...(template !== undefined ? { template } : {}),
      body,
    };
    this.transactions.push(tx);
    const answer = {
      ...INIT_SHAPE,
      transaction_id: tx.id,
      request_uri: tx.requestUri,
      authorization_request_uri: `haip-vp://?client_id=${encodeURIComponent(MOCK_CLIENT_ID)}&request_uri=${encodeURIComponent(tx.requestUri)}`,
    };
    delete answer._source;
    return Response.json(answer);
  }

  #result(txId: string, code: string | null): Response {
    const tx = this.transactions.find((t) => t.id === txId);
    if (!tx) return new Response(null, { status: 404 });
    if (!tx.response) return new Response(null, { status: 400 });
    if (tx.responseCode !== undefined && code !== tx.responseCode) {
      return new Response(null, { status: 400 });
    }
    return Response.json(tx.response);
  }

  /** The transaction a wallet link or request URI points at. */
  find(linkOrRequestUri: string): MockTransaction | undefined {
    let requestUri = linkOrRequestUri;
    try {
      const u = new URL(linkOrRequestUri);
      requestUri = u.searchParams.get('request_uri') ?? linkOrRequestUri;
    } catch {}
    return this.transactions.find((t) => t.requestUri === requestUri);
  }

  /**
   * A wallet answers the transaction behind `link`. Returns whether the
   * sidecar accepted it and, for same-device, where it sends the wallet.
   */
  present(link: string, answer: WalletAnswer): { accepted: boolean; redirectUri?: string } {
    const tx = this.find(link);
    if (!tx) return { accepted: false };
    if (tx.response) return { accepted: false };
    // The sidecar binds the device signature to the nonce and our client id (S4).
    if ((answer.nonce ?? tx.nonce) !== tx.nonce) return { accepted: false };
    if ((answer.audience ?? MOCK_CLIENT_ID) !== MOCK_CLIENT_ID) return { accepted: false };
    const method = (Object.keys(ATTESTATION) as EudiMethod[]).find(
      (k) => ATTESTATION[k].docType === tx.docType,
    ) as EudiMethod;
    const namespace = ATTESTATION[method].namespace;
    let response: Record<string, unknown>;
    if (answer.raw) response = answer.raw;
    else if (answer.error) response = { error: answer.error };
    else {
      response = {
        vp_token: {
          [Object.keys(RESPONSE_SHAPE.vp_token)[0] as string]: [
            deviceResponse({
              docType: answer.docType ?? tx.docType,
              namespace,
              ...(answer.ageOver18 !== undefined ? { ageOver18: answer.ageOver18 } : {}),
              ...(answer.extra ? { extra: answer.extra } : {}),
              ...(answer.documents !== undefined ? { documents: answer.documents } : {}),
            }),
          ],
        },
      };
    }
    if (this.alwaysAccept)
      response = { ...response, trust_info: { trusted: false, documents: [] } };
    tx.response = response;
    if (tx.template === undefined) return { accepted: true };
    tx.responseCode = id();
    return { accepted: true, redirectUri: tx.template.replace('{RESPONSE_CODE}', tx.responseCode) };
  }
}
