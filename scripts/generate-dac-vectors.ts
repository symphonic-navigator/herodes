// SPDX-License-Identifier: MIT
//
// Generates the DAC v1 test vectors in spec/v1/vectors/ from fixed inputs.
// Run: bun run scripts/generate-dac-vectors.ts
//
// Everything except the signatures is deterministic: ES256 signatures are
// randomised, so tests verify the vectors instead of comparing bytes.
// Uses only WebCrypto, so the vectors do not depend on the JOSE library the
// tests verify them with.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// An optional argument lets the test suite regenerate into a scratch directory.
const OUT =
  process.argv[2] ??
  join(dirname(new URL(import.meta.url).pathname), '..', 'spec', 'v1', 'vectors');

// Fixed point in time every vector is judged against (2026-12-06T12:00:00Z).
const NOW = 1796558400;
const SKEW = 30;

// TEST-ONLY keys. They are public in this repository and MUST NOT be used for anything else.
const KEYS = {
  _warning: 'TEST ONLY. These private keys are public. Never use them outside tests.',
  issuer: 'https://age.example.org/t/acme',
  app: {
    app_id: 'shop',
    kid: 'shop-test-1',
    return_uris: ['https://shop.example.com/age/return'],
    private_jwk: {
      kty: 'EC',
      crv: 'P-256',
      x: 'Ovj7mY0FT-Cm5oxx58vVm3GupUu6eJJFfYpvsiYSwCQ',
      y: 'wXddsIoTKimotRlfd73msFjpCL8wn1gSAKeoY4RY_18',
      d: 'KpNtNnpd-OAt57iKahFE_bdJQx18dy1E6gLtsEskU80',
    },
  },
  service: {
    kid: 'acme-test-1',
    private_jwk: {
      kty: 'EC',
      crv: 'P-256',
      x: '8V6eyVZFBgRD5ZBVsIvPqxPxuTswj2lf0w43BctpP-E',
      y: '6XAcqfptO5UMsvVjML6lgvoZv_IYUVB-VyTeFp3CREw',
      d: '9eQJaw215xiSHCDxplYkwi1pm56xws22dx0-IJzcjwM',
    },
  },
  // A key registered nowhere, for "wrong signature" vectors.
  stranger: {
    kid: 'stranger-1',
    private_jwk: {
      kty: 'EC',
      crv: 'P-256',
      x: 'nhfbADbdgUb6f1UGB-D0DDu8tVD3yk8xlFOlfg6gd-E',
      y: 'rba96e58vyMf4iI2px9_jA6xrGwV1_ObaafWWdvry4A',
      d: 'pPqmz1vhedZIPsEXF-9zIIkOSHNRHfzQP25lyEHc1ig',
    },
  },
} as const;

type Jwk = { kty: string; crv: string; x: string; y: string; d: string };
type Json = Record<string, unknown>;

const publicJwk = (k: Jwk, kid: string) => ({ kty: k.kty, crv: k.crv, x: k.x, y: k.y, kid });

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const b64json = (v: unknown): string => b64url(new TextEncoder().encode(JSON.stringify(v)));

async function sign(header: Json, payload: Json, key: Jwk): Promise<string> {
  const input = `${b64json(header)}.${b64json(payload)}`;
  if (header.alg === 'none') return `${input}.`;
  const k = await crypto.subtle.importKey(
    'jwk',
    key,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  // WebCrypto returns r || s, which is exactly the JWS ES256 signature encoding.
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    k,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

// ---------------------------------------------------------------------------
// Subjects (DAC 3). `normalised` is written by hand; the reference
// normalisation below must agree, or generation fails.

const MAX_SUBJECT_BYTES = 320;
const bytes = (s: string) => new TextEncoder().encode(s).length;

function normalise(raw: string): string | null {
  const s = raw.trim();
  const i = s.indexOf(':');
  if (i < 0) return null;
  const type = s.slice(0, i).toLowerCase();
  let value = s.slice(i + 1);
  if (value.length === 0) return null;
  if (type === 'email') value = value.toLowerCase();
  else if (type !== 'account' && !/^[a-z0-9-]{1,32}$/.test(type)) return null;
  const out = `${type}:${value}`;
  return bytes(out) > MAX_SUBJECT_BYTES ? null : out;
}

const pad = (prefix: string, total: number, fill = 'a') =>
  prefix + fill.repeat(total - bytes(prefix));

const SUBJECTS: Array<{ input: string; normalised: string | null; note: string }> = [
  { input: 'Email:A@B.org', normalised: 'email:a@b.org', note: 'type and address lower-cased' },
  { input: 'GitHub:583231', normalised: 'github:583231', note: 'provider type lower-cased' },
  { input: 'account:AbC', normalised: 'account:AbC', note: 'account ids are byte for byte' },
  { input: 'GitHub:AbC', normalised: 'github:AbC', note: 'provider subjects are byte for byte' },
  { input: '  EMAIL:Foo@Example.ORG\t\n', normalised: 'email:foo@example.org', note: 'trim' },
  { input: 'email:ÄRGER@example.org', normalised: 'email:ärger@example.org', note: 'non-ASCII' },
  {
    input: 'email:İnfo@example.org',
    normalised: 'email:i̇nfo@example.org',
    note: 'dotted capital I: locale-independent toLowerCase() gives i + U+0307, never a plain i',
  },
  {
    input: 'email:first.last+tag@Example.org',
    normalised: 'email:first.last+tag@example.org',
    note: 'no removal of dots or +tags',
  },
  {
    input: 'discord:80351110224678912',
    normalised: 'discord:80351110224678912',
    note: 'provider',
  },
  { input: 'accounts:x', normalised: 'accounts:x', note: 'a provider may be named accounts' },
  { input: 'email:', normalised: null, note: 'email with an empty value' },
  { input: 'email:   ', normalised: null, note: 'empty after trimming' },
  { input: 'account:', normalised: null, note: 'account with an empty value' },
  { input: 'github', normalised: null, note: 'no type separator' },
  { input: ':583231', normalised: null, note: 'empty type' },
  { input: 'git hub:1', normalised: null, note: 'type outside [a-z0-9-]' },
  { input: 'email :a@b.org', normalised: null, note: 'whitespace inside the type is not trimmed' },
  { input: 'ärger:1', normalised: null, note: 'non-ASCII type' },
  { input: `${'a'.repeat(33)}:1`, normalised: null, note: 'type longer than 32' },
  {
    input: pad('account:', 320),
    normalised: pad('account:', 320),
    note: '320 bytes, the limit',
  },
  { input: pad('account:', 321), normalised: null, note: '321 bytes' },
  {
    input: ` ${pad('account:', 320)} `,
    normalised: pad('account:', 320),
    note: 'the limit applies after trimming',
  },
  {
    input: `${pad('email:', 318)}İ`,
    normalised: null,
    note: '320 bytes before, 321 after lower-casing (İ is 2 bytes, i + U+0307 is 3): the limit applies after normalisation',
  },
  {
    input: `${pad('email:', 317)}İ`,
    normalised: `${pad('email:', 317)}i̇`,
    note: '319 bytes before, 320 after lower-casing',
  },
];

// ---------------------------------------------------------------------------
// Messages (DAC 5.1-5.5, 5.7), judged at NOW by a service that registered
// KEYS.app with KEYS.app.return_uris for KEYS.issuer.

type Kind = 'request' | 'redeem' | 'lookup' | 'delete';
type Verdict = 'valid' | 'invalid';
const TYP: Record<Kind, string> = {
  request: 'dac-request+jwt',
  redeem: 'dac-redeem+jwt',
  lookup: 'dac-lookup+jwt',
  delete: 'dac-delete+jwt',
};

let counter = 0;
// Deterministic, distinct base64url jti values of the given length.
function jti(len = 22): string {
  counter += 1;
  const seed = `dac-v1-vector-${counter}-`;
  return Buffer.from(seed.repeat(8)).toString('base64url').replace(/=/g, '').slice(0, len);
}

const CODE = 'Q2hhbmdlIG1lOiB0aGlzIGlzIGEgdGVzdCBjb2RlIQ'.padEnd(43, 'A').slice(0, 43);
const STATE = 'c5d1f2e7a9b4c3d2e1f0a9b8';

function base(kind: Kind): Json {
  const common = { iss: KEYS.app.app_id, aud: KEYS.issuer, iat: NOW, exp: NOW + 120, jti: jti() };
  switch (kind) {
    case 'request':
      return { ...common, return_uri: KEYS.app.return_uris[0], state: STATE };
    case 'redeem':
      return { ...common, code: CODE };
    case 'lookup':
    case 'delete':
      return { ...common, subject: 'email:person@example.org' };
  }
}

interface MessageCase {
  name: string;
  kind: Kind;
  verdict: Verdict;
  reason: string;
  header?: Json; // merged over the default header; undefined values remove a field
  payload?: Json; // merged over base(kind); undefined values remove a claim
  key?: 'app' | 'stranger';
}

const without = (o: Json): Json =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const MESSAGE_CASES: MessageCase[] = [
  // valid
  { name: 'request minimal', kind: 'request', verdict: 'valid', reason: 'ok' },
  {
    name: 'request with subject, profile and blocking_variant',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { subject: 'github:583231', profile: 'eu', blocking_variant: 'restricted' },
  },
  {
    name: 'request with confirm_email',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { confirm_email: 'Person@Example.org', blocking_variant: 'malicious_compliance' },
  },
  {
    name: 'request with an unknown claim the service ignores',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { future_claim: 'ignored' },
  },
  {
    name: 'request lifetime exactly 120 s',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { iat: NOW - 60, exp: NOW + 60 },
  },
  {
    name: 'request iat 29 s in the future',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { iat: NOW + 29, exp: NOW + 29 + 120 },
  },
  {
    name: 'request iat 30 s in the future',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { iat: NOW + 30, exp: NOW + 30 + 120 },
  },
  {
    name: 'request jti 16 characters',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { jti: jti(16) },
  },
  {
    name: 'request jti 64 characters',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { jti: jti(64) },
  },
  {
    name: 'request state 16 characters',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { state: 'abcdefghijklmnop' },
  },
  {
    name: 'request state 256 printable characters',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { state: ' !"#$%&\'()*+,-./0123456789:;<=>?@AZ[\\]^_`az{|}~'.padEnd(256, 'x') },
  },
  {
    name: 'request expired 29 s ago, inside the skew',
    kind: 'request',
    verdict: 'valid',
    reason: 'ok',
    payload: { iat: NOW - 149, exp: NOW - 29 },
  },
  { name: 'redeem', kind: 'redeem', verdict: 'valid', reason: 'ok' },
  { name: 'lookup', kind: 'lookup', verdict: 'valid', reason: 'ok' },
  {
    name: 'lookup with a 320-byte subject',
    kind: 'lookup',
    verdict: 'valid',
    reason: 'ok',
    payload: { subject: pad('account:', 320) },
  },
  { name: 'delete', kind: 'delete', verdict: 'valid', reason: 'ok' },

  // missing claims
  ...(['iss', 'aud', 'iat', 'exp', 'jti', 'return_uri', 'state'] as const).map(
    (c): MessageCase => ({
      name: `request without ${c}`,
      kind: 'request',
      verdict: 'invalid',
      reason: 'missing_claim',
      payload: { [c]: undefined },
    }),
  ),
  ...(['iss', 'aud', 'iat', 'exp', 'jti', 'code'] as const).map(
    (c): MessageCase => ({
      name: `redeem without ${c}`,
      kind: 'redeem',
      verdict: 'invalid',
      reason: 'missing_claim',
      payload: { [c]: undefined },
    }),
  ),
  ...(['lookup', 'delete'] as const).map(
    (k): MessageCase => ({
      name: `${k} without subject`,
      kind: k,
      verdict: 'invalid',
      reason: 'missing_claim',
      payload: { subject: undefined },
    }),
  ),

  // header
  {
    name: 'alg ES384',
    kind: 'request',
    verdict: 'invalid',
    reason: 'alg',
    header: { alg: 'ES384' },
  },
  { name: 'alg none', kind: 'request', verdict: 'invalid', reason: 'alg', header: { alg: 'none' } },
  { name: 'typ JWT', kind: 'request', verdict: 'invalid', reason: 'typ', header: { typ: 'JWT' } },
  {
    name: 'typ of another message',
    kind: 'request',
    verdict: 'invalid',
    reason: 'typ',
    header: { typ: 'dac-lookup+jwt' },
  },
  {
    name: 'typ missing',
    kind: 'request',
    verdict: 'invalid',
    reason: 'typ',
    header: { typ: undefined },
  },
  {
    name: 'jwk header',
    kind: 'request',
    verdict: 'invalid',
    reason: 'header_key',
    header: { jwk: publicJwk(KEYS.stranger.private_jwk, KEYS.stranger.kid) },
    key: 'stranger',
  },
  {
    name: 'jku header',
    kind: 'request',
    verdict: 'invalid',
    reason: 'header_key',
    header: { jku: 'https://attacker.example.net/jwks.json' },
  },
  {
    name: 'x5u header',
    kind: 'request',
    verdict: 'invalid',
    reason: 'header_key',
    header: { x5u: 'https://attacker.example.net/cert.pem' },
  },
  {
    name: 'x5c header',
    kind: 'request',
    verdict: 'invalid',
    reason: 'header_key',
    header: { x5c: ['MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'] },
  },
  {
    name: 'unknown crit',
    kind: 'request',
    verdict: 'invalid',
    reason: 'crit',
    header: { crit: ['exp_v2'], exp_v2: 1 },
  },
  {
    name: 'kid not registered',
    kind: 'request',
    verdict: 'invalid',
    reason: 'kid',
    header: { kid: 'shop-unknown' },
  },
  {
    name: 'signed by an unregistered key under the registered kid',
    kind: 'request',
    verdict: 'invalid',
    reason: 'signature',
    key: 'stranger',
  },

  // common claims
  {
    name: 'exp 121 s after iat',
    kind: 'request',
    verdict: 'invalid',
    reason: 'lifetime',
    payload: { exp: NOW + 121 },
  },
  {
    name: 'iat 31 s in the future',
    kind: 'request',
    verdict: 'invalid',
    reason: 'iat_future',
    payload: { iat: NOW + 31, exp: NOW + 31 + 120 },
  },
  {
    name: 'expired 30 s ago (RFC 7519: not on or after exp)',
    kind: 'request',
    verdict: 'invalid',
    reason: 'expired',
    payload: { iat: NOW - 150, exp: NOW - 30 },
  },
  {
    name: 'aud of another tenant',
    kind: 'request',
    verdict: 'invalid',
    reason: 'aud',
    payload: { aud: 'https://age.example.org/t/other' },
  },
  {
    name: 'iss of another app',
    kind: 'request',
    verdict: 'invalid',
    reason: 'iss',
    payload: { iss: 'other-app' },
  },
  {
    name: 'iss not an app_id',
    kind: 'request',
    verdict: 'invalid',
    reason: 'iss',
    payload: { iss: 'Shop' },
  },
  {
    name: 'iat not an integer',
    kind: 'request',
    verdict: 'invalid',
    reason: 'iat',
    payload: { iat: NOW + 0.5 },
  },
  {
    name: 'jti 15 characters',
    kind: 'request',
    verdict: 'invalid',
    reason: 'jti',
    payload: { jti: jti(15) },
  },
  {
    name: 'jti 65 characters',
    kind: 'request',
    verdict: 'invalid',
    reason: 'jti',
    payload: { jti: jti(65) },
  },
  {
    name: 'jti not base64url',
    kind: 'request',
    verdict: 'invalid',
    reason: 'jti',
    payload: { jti: 'abcdefghijklmnop+' },
  },

  // request claims
  {
    name: 'state 15 characters',
    kind: 'request',
    verdict: 'invalid',
    reason: 'state',
    payload: { state: 'abcdefghijklmno' },
  },
  {
    name: 'state 257 characters',
    kind: 'request',
    verdict: 'invalid',
    reason: 'state',
    payload: { state: 'x'.repeat(257) },
  },
  {
    name: 'state with a non-ASCII character',
    kind: 'request',
    verdict: 'invalid',
    reason: 'state',
    payload: { state: 'abcdefghijklmnopä' },
  },
  {
    name: 'subject and confirm_email together',
    kind: 'request',
    verdict: 'invalid',
    reason: 'subject_and_confirm_email',
    payload: { subject: 'email:a@b.org', confirm_email: 'a@b.org' },
  },
  {
    name: 'return_uri not registered',
    kind: 'request',
    verdict: 'invalid',
    reason: 'return_uri',
    payload: { return_uri: 'https://shop.example.com/age/return/' },
  },
  {
    name: 'blocking_variant unknown',
    kind: 'request',
    verdict: 'invalid',
    reason: 'blocking_variant',
    payload: { blocking_variant: 'none' },
  },
  {
    name: 'code 42 characters',
    kind: 'redeem',
    verdict: 'invalid',
    reason: 'code',
    payload: { code: CODE.slice(0, 42) },
  },

  // subjects in signed messages must already be normalised
  {
    name: 'lookup subject with an upper-case type',
    kind: 'lookup',
    verdict: 'invalid',
    reason: 'subject',
    payload: { subject: 'GitHub:583231' },
  },
  {
    name: 'lookup subject with an upper-case address',
    kind: 'lookup',
    verdict: 'invalid',
    reason: 'subject',
    payload: { subject: 'email:Person@example.org' },
  },
  {
    name: 'lookup subject with surrounding whitespace',
    kind: 'lookup',
    verdict: 'invalid',
    reason: 'subject',
    payload: { subject: ' email:person@example.org ' },
  },
  {
    name: 'lookup subject 321 bytes',
    kind: 'lookup',
    verdict: 'invalid',
    reason: 'subject',
    payload: { subject: pad('account:', 321) },
  },
  {
    name: 'lookup subject 320 characters but 321 bytes',
    kind: 'lookup',
    verdict: 'invalid',
    reason: 'subject',
    payload: { subject: `${pad('account:', 319)}ä` },
  },
  {
    name: 'delete subject with an empty value',
    kind: 'delete',
    verdict: 'invalid',
    reason: 'subject',
    payload: { subject: 'email:' },
  },
];

// ---------------------------------------------------------------------------
// Answers (DAC 5.6), judged at NOW by the app KEYS.app that sent a request
// with jti REQ (and STATE for flows).

const REQ = 'Zk2hN1Q0b3p1m8xYq4cT1g';

interface AnswerCase {
  name: string;
  verdict: Verdict;
  reason: string;
  flow: boolean; // false: the answer to a lookup, no state expected
  header?: Json;
  payload?: Json;
  key?: 'service' | 'app';
}

function answerBase(flow: boolean): Json {
  return {
    iss: KEYS.issuer,
    aud: KEYS.app.app_id,
    iat: NOW,
    exp: NOW + 300,
    jti: jti(),
    req: REQ,
    ...(flow ? { state: STATE } : {}),
    result: 'confirmed',
  };
}

const ANSWER_CASES: AnswerCase[] = [
  { name: 'flow confirmed', verdict: 'valid', reason: 'ok', flow: true },
  {
    name: 'flow not_confirmed',
    verdict: 'valid',
    reason: 'ok',
    flow: true,
    payload: { result: 'not_confirmed' },
  },
  { name: 'lookup confirmed', verdict: 'valid', reason: 'ok', flow: false },
  {
    name: 'lookup not_confirmed',
    verdict: 'valid',
    reason: 'ok',
    flow: false,
    payload: { result: 'not_confirmed' },
  },
  {
    name: 'issued 30 s in the future',
    verdict: 'valid',
    reason: 'ok',
    flow: true,
    payload: { iat: NOW + 30, exp: NOW + 330 },
  },
  {
    name: 'extra claim',
    verdict: 'invalid',
    reason: 'extra_claim',
    flow: true,
    payload: { method: 'eudi:wallet' },
  },
  {
    name: 'state in a lookup answer',
    verdict: 'invalid',
    reason: 'state',
    flow: false,
    payload: { state: STATE },
  },
  {
    name: 'state missing in a flow answer',
    verdict: 'invalid',
    reason: 'state',
    flow: true,
    payload: { state: undefined },
  },
  {
    name: 'state differs',
    verdict: 'invalid',
    reason: 'state',
    flow: true,
    payload: { state: 'c5d1f2e7a9b4c3d2e1f0a9b9' },
  },
  {
    name: 'aud of another app',
    verdict: 'invalid',
    reason: 'aud',
    flow: true,
    payload: { aud: 'other-app' },
  },
  {
    name: 'iss of another tenant',
    verdict: 'invalid',
    reason: 'iss',
    flow: true,
    payload: { iss: 'https://age.example.org/t/other' },
  },
  {
    name: 'req differs',
    verdict: 'invalid',
    reason: 'req',
    flow: true,
    payload: { req: 'Zk2hN1Q0b3p1m8xYq4cT1h' },
  },
  {
    name: 'exp - iat = 299',
    verdict: 'invalid',
    reason: 'answer_lifetime',
    flow: true,
    payload: { exp: NOW + 299 },
  },
  {
    name: 'exp - iat = 600',
    verdict: 'invalid',
    reason: 'answer_lifetime',
    flow: true,
    payload: { exp: NOW + 600 },
  },
  {
    name: 'expired 29 s ago, inside the skew',
    verdict: 'valid',
    reason: 'ok',
    flow: true,
    payload: { iat: NOW - 329, exp: NOW - 29 },
  },
  {
    name: 'expired 30 s ago (RFC 7519: not on or after exp)',
    verdict: 'invalid',
    reason: 'expired',
    flow: true,
    payload: { iat: NOW - 330, exp: NOW - 30 },
  },
  {
    name: 'result unknown',
    verdict: 'invalid',
    reason: 'result',
    flow: true,
    payload: { result: 'maybe' },
  },
  ...(['iss', 'aud', 'iat', 'exp', 'jti', 'req', 'result'] as const).map(
    (c): AnswerCase => ({
      name: `${c} missing`,
      verdict: 'invalid',
      reason: 'missing_claim',
      flow: true,
      payload: { [c]: undefined },
    }),
  ),
  {
    name: 'typ of a request',
    verdict: 'invalid',
    reason: 'typ',
    flow: true,
    header: { typ: 'dac-request+jwt' },
  },
  { name: 'alg none', verdict: 'invalid', reason: 'alg', flow: true, header: { alg: 'none' } },
  {
    name: 'signed by the app key under the service kid',
    verdict: 'invalid',
    reason: 'signature',
    flow: true,
    key: 'app',
  },
  {
    name: 'kid not in the JWKS',
    verdict: 'invalid',
    reason: 'kid',
    flow: true,
    header: { kid: 'acme-unknown' },
  },
];

// ---------------------------------------------------------------------------

async function main() {
  for (const s of SUBJECTS) {
    const got = normalise(s.input);
    if (got !== s.normalised) {
      throw new Error(`subject vector disagrees with the reference normalisation: ${s.note}`);
    }
  }

  const keyOf = (k: 'app' | 'service' | 'stranger'): Jwk => KEYS[k].private_jwk as Jwk;

  const messages = [];
  for (const c of MESSAGE_CASES) {
    const header = without({ alg: 'ES256', typ: TYP[c.kind], kid: KEYS.app.kid, ...c.header });
    const payload = without({ ...base(c.kind), ...c.payload });
    const jws = await sign(header, payload, keyOf(c.key ?? 'app'));
    messages.push({
      name: c.name,
      kind: c.kind,
      verdict: c.verdict,
      reason: c.reason,
      now: NOW,
      header,
      payload,
      jws,
    });
  }

  const answers = [];
  for (const c of ANSWER_CASES) {
    const header = without({
      alg: 'ES256',
      typ: 'dac-answer+jwt',
      kid: KEYS.service.kid,
      ...c.header,
    });
    const payload = without({ ...answerBase(c.flow), ...c.payload });
    const jws = await sign(header, payload, keyOf(c.key ?? 'service'));
    const expect = {
      issuer: KEYS.issuer,
      app_id: KEYS.app.app_id,
      req: REQ,
      ...(c.flow ? { state: STATE } : {}),
    };
    answers.push({
      name: c.name,
      verdict: c.verdict,
      reason: c.reason,
      now: NOW,
      expect,
      header,
      payload,
      jws,
    });
  }

  const keys = {
    _warning: KEYS._warning,
    now: NOW,
    skew: SKEW,
    issuer: KEYS.issuer,
    app: {
      app_id: KEYS.app.app_id,
      return_uris: KEYS.app.return_uris,
      kid: KEYS.app.kid,
      private_jwk: { ...KEYS.app.private_jwk, kid: KEYS.app.kid },
      jwks: { keys: [publicJwk(KEYS.app.private_jwk, KEYS.app.kid)] },
    },
    service: {
      kid: KEYS.service.kid,
      private_jwk: { ...KEYS.service.private_jwk, kid: KEYS.service.kid },
      jwks: { keys: [publicJwk(KEYS.service.private_jwk, KEYS.service.kid)] },
    },
    stranger: {
      kid: KEYS.stranger.kid,
      private_jwk: { ...KEYS.stranger.private_jwk, kid: KEYS.stranger.kid },
    },
  };

  mkdirSync(OUT, { recursive: true });
  const write = (name: string, v: unknown) =>
    writeFileSync(join(OUT, name), `${JSON.stringify(v, null, 2)}\n`);
  write('keys.json', keys);
  write('subjects.json', SUBJECTS);
  write('messages.json', messages);
  write('answers.json', answers);
}

await main();
