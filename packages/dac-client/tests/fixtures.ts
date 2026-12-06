// SPDX-License-Identifier: MIT
//
// Test fixtures: the test-only keys of spec/v1/vectors/keys.json, the DAC
// schemas, and a fake DAC service behind a mocked fetch.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import { CompactSign, compactVerify, importJWK, type JWK } from 'jose';

const SPEC = join(import.meta.dir, '../../../spec/v1');
const json = <T>(...p: string[]): T => JSON.parse(readFileSync(join(SPEC, ...p), 'utf8')) as T;

export interface Keys {
  now: number;
  skew: number;
  issuer: string;
  app: {
    app_id: string;
    kid: string;
    return_uris: string[];
    private_jwk: JWK;
    jwks: { keys: JWK[] };
  };
  service: { kid: string; private_jwk: JWK; jwks: { keys: JWK[] } };
  stranger: { kid: string; private_jwk: JWK };
}
export const keys = json<Keys>('vectors', 'keys.json');

export interface AnswerVector {
  name: string;
  verdict: 'valid' | 'invalid';
  reason: string;
  now: number;
  expect: { issuer: string; app_id: string; req: string; state?: string };
  payload: Record<string, unknown>;
  jws: string;
}
export const answerVectors = json<AnswerVector[]>('vectors', 'answers.json');

const ajv = new Ajv2020({ strict: true, allErrors: true });
export const schema: Record<string, ValidateFunction> = {};
for (const n of ['header', 'request', 'redeem', 'lookup', 'delete', 'answer', 'metadata']) {
  schema[n] = ajv.compile(json('schemas', `${n}.schema.json`));
}

export const ORIGIN = 'https://age.example.org';
export const METADATA = {
  issuer: keys.issuer,
  dac_versions: ['1'],
  jwks_uri: `${ORIGIN}/.well-known/dac/t/acme/jwks.json`,
  pushed_request_endpoint: `${ORIGIN}/t/acme/dac/v1/par`,
  start_endpoint: `${ORIGIN}/t/acme/dac/v1/start`,
  token_endpoint: `${ORIGIN}/t/acme/dac/v1/token`,
  lookup_endpoint: `${ORIGIN}/t/acme/dac/v1/lookup`,
  delete_endpoint: `${ORIGIN}/t/acme/dac/v1/delete`,
};

export const decode = (jws: string) => {
  const [h, p] = jws.split('.');
  const d = (s = '') => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
  return { header: d(h), payload: d(p) } as {
    header: Record<string, unknown>;
    payload: Record<string, unknown>;
  };
};

/** Signs an answer with the test service key (or another key under another kid). */
export async function signAnswer(
  payload: Record<string, unknown>,
  o: { jwk?: JWK; kid?: string; typ?: string } = {},
): Promise<string> {
  const key = await importJWK(o.jwk ?? keys.service.private_jwk, 'ES256');
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({
      alg: 'ES256',
      typ: o.typ ?? 'dac-answer+jwt',
      kid: o.kid ?? keys.service.kid,
    })
    .sign(key);
}

export async function appSignatureOk(jws: string): Promise<boolean> {
  try {
    await compactVerify(jws, await importJWK(keys.app.jwks.keys[0]!, 'ES256'), {
      algorithms: ['ES256'],
    });
    return true;
  } catch {
    return false;
  }
}

export interface Call {
  url: string;
  method: string;
  contentType: string | null;
  redirect: RequestRedirect | undefined;
  form: URLSearchParams | null;
}

/**
 * A fake service. Each route is a handler returning a Response; unhandled
 * URLs give 404. Every call is recorded.
 */
export function fakeService(routes: Record<string, (c: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      contentType: headers.get('content-type'),
      redirect: init?.redirect,
      form: body === null ? null : new URLSearchParams(body),
    };
    calls.push(call);
    const route = routes[url];
    return route ? route(call) : new Response('', { status: 404 });
  }) as typeof fetch;
  return { calls, fetch: fetchImpl };
}

export const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const jwtResponse = (jws: string) =>
  new Response(jws, { status: 200, headers: { 'content-type': 'application/jwt' } });

export const discoveryRoutes = (jwks: { keys: JWK[] } = keys.service.jwks) => ({
  [`${ORIGIN}/.well-known/dac/t/acme`]: () => jsonResponse(200, METADATA),
  [METADATA.jwks_uri]: () => jsonResponse(200, jwks),
});
