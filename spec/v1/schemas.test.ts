// SPDX-License-Identifier: MIT
//
// Checks the DAC v1 schemas and vectors against each other and against the
// examples in spec/dac-v1.md. The signatures are verified with jose, an
// implementation independent of the WebCrypto code that made them.

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import { compactVerify, decodeProtectedHeader, importJWK, type JWK } from 'jose';

const HERE = import.meta.dir;
const read = (...p: string[]) => readFileSync(join(HERE, ...p), 'utf8');
const json = <T>(...p: string[]): T => JSON.parse(read(...p)) as T;

type Json = Record<string, unknown>;
type Verdict = 'valid' | 'invalid';
interface MessageVector {
  name: string;
  kind: 'request' | 'redeem' | 'lookup' | 'delete';
  verdict: Verdict;
  reason: string;
  now: number;
  header: Json;
  payload: Json;
  jws: string;
}
interface AnswerVector {
  name: string;
  verdict: Verdict;
  reason: string;
  now: number;
  expect: { issuer: string; app_id: string; req: string; state?: string };
  header: Json;
  payload: Json;
  jws: string;
}
interface Keys {
  now: number;
  skew: number;
  issuer: string;
  app: { app_id: string; kid: string; return_uris: string[]; jwks: { keys: JWK[] } };
  service: { kid: string; jwks: { keys: JWK[] } };
}

const SCHEMA_NAMES = [
  'header',
  'request',
  'redeem',
  'lookup',
  'delete',
  'answer',
  'par-response',
  'error',
  'metadata',
] as const;
type SchemaName = (typeof SCHEMA_NAMES)[number];

const ajv = new Ajv2020({ strict: true, allErrors: true });
const validators = {} as Record<SchemaName, ValidateFunction>;
for (const name of SCHEMA_NAMES) {
  validators[name] = ajv.compile(json(`schemas`, `${name}.schema.json`));
}

const keys = json<Keys>('vectors', 'keys.json');
const subjects = json<Array<{ input: string; normalised: string | null }>>(
  'vectors',
  'subjects.json',
);
const messages = json<MessageVector[]>('vectors', 'messages.json');
const answers = json<AnswerVector[]>('vectors', 'answers.json');

const TYP = {
  request: 'dac-request+jwt',
  redeem: 'dac-redeem+jwt',
  lookup: 'dac-lookup+jwt',
  delete: 'dac-delete+jwt',
  answer: 'dac-answer+jwt',
} as const;

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

// DAC 3 normalisation, written apart from the generator's on purpose.
function normaliseIndependently(raw: string): string | null {
  const m = /^([^:]*):([\s\S]*)$/u.exec(raw.trim());
  if (!m) return null;
  const type = (m[1] ?? '').toLowerCase();
  const rest = m[2] ?? '';
  if (rest === '') return null;
  if (type !== 'email' && type !== 'account' && !/^[a-z0-9-]{1,32}$/.test(type)) return null;
  const out = `${type}:${type === 'email' ? rest.toLowerCase() : rest}`;
  return Buffer.byteLength(out, 'utf8') <= 320 ? out : null;
}

// A subject inside a signed message must already be normalised (DAC 3).
function subjectIsNormalised(s: string): boolean {
  if (!/^(?:email|account|[a-z0-9-]{1,32}):[\s\S]*\S$/u.test(s)) return false;
  if (utf8Bytes(s) > 320) return false;
  return !s.startsWith('email:') || s === s.toLowerCase();
}

async function signatureOk(jws: string, jwks: JWK[]): Promise<boolean> {
  try {
    const { kid } = decodeProtectedHeader(jws);
    const jwk = jwks.find((k) => k.kid === kid);
    if (!jwk) return false;
    const key = await importJWK(jwk, 'ES256');
    await compactVerify(jws, key, { algorithms: ['ES256'] });
    return true;
  } catch {
    return false;
  }
}

function decode(jws: string): { header: Json; payload: Json } {
  const [h, p] = jws.split('.');
  const dec = (s = '') => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Json;
  return { header: dec(h), payload: dec(p) };
}

const HEADER_FIELDS = new Set(['alg', 'typ', 'kid']);

// Names the reason behind each schema error, so a vector cannot pass by
// failing for something other than what it claims.
function schemaReasons(errors: ValidateFunction['errors']): string[] {
  return (errors ?? []).map((e) => {
    if (e.keyword === 'required') {
      const missing = String(e.params.missingProperty);
      return HEADER_FIELDS.has(missing) ? missing : 'missing_claim';
    }
    if (e.keyword === 'not') return 'subject_and_confirm_email';
    if (e.keyword === 'additionalProperties') return 'extra_claim';
    const field = e.instancePath.split('/')[1] ?? '';
    if (['jwk', 'jku', 'x5u', 'x5c'].includes(field)) return 'header_key';
    return field;
  });
}

function validate(name: SchemaName, value: Json): string[] {
  const v = validators[name];
  return v(value) ? [] : schemaReasons(v.errors);
}

async function judgeMessage(v: MessageVector): Promise<Set<string>> {
  const { header, payload: p } = decode(v.jws);
  const failed = [...validate('header', header), ...validate(v.kind, p)];
  if (header.typ !== TYP[v.kind]) failed.push('typ');
  if (!keys.app.jwks.keys.some((k) => k.kid === header.kid)) failed.push('kid');
  else if (!(await signatureOk(v.jws, keys.app.jwks.keys))) failed.push('signature');
  // Equality rules apply to claims that are present; absence is the schema's.
  if ('iss' in p && p.iss !== keys.app.app_id) failed.push('iss');
  if ('aud' in p && p.aud !== keys.issuer) failed.push('aud');
  if (typeof p.iat === 'number' && typeof p.exp === 'number' && p.exp - p.iat > 120) {
    failed.push('lifetime');
  }
  if (typeof p.iat === 'number' && p.iat > v.now + keys.skew) failed.push('iat_future');
  if (typeof p.exp === 'number' && p.exp <= v.now - keys.skew) failed.push('expired');
  if (
    v.kind === 'request' &&
    'return_uri' in p &&
    !keys.app.return_uris.includes(p.return_uri as string)
  ) {
    failed.push('return_uri');
  }
  if (typeof p.subject === 'string' && !subjectIsNormalised(p.subject)) failed.push('subject');
  return new Set(failed);
}

async function judgeAnswer(v: AnswerVector): Promise<Set<string>> {
  const { header, payload: p } = decode(v.jws);
  const failed = [...validate('header', header), ...validate('answer', p)];
  if (header.typ !== TYP.answer) failed.push('typ');
  if (!keys.service.jwks.keys.some((k) => k.kid === header.kid)) failed.push('kid');
  else if (!(await signatureOk(v.jws, keys.service.jwks.keys))) failed.push('signature');
  if ('iss' in p && p.iss !== v.expect.issuer) failed.push('iss');
  if ('aud' in p && p.aud !== v.expect.app_id) failed.push('aud');
  if ('req' in p && p.req !== v.expect.req) failed.push('req');
  // state: present and equal in flow answers, absent in lookup answers.
  if (p.state !== v.expect.state) failed.push('state');
  if (typeof p.iat === 'number' && typeof p.exp === 'number' && p.exp - p.iat !== 300) {
    failed.push('answer_lifetime');
  }
  if (typeof p.exp === 'number' && p.exp <= v.now - keys.skew) failed.push('expired');
  return new Set(failed);
}

// A forged alg, an embedded key or an unknown crit also makes JWS verification fail.
const COMPANIONS: Record<string, string[]> = {
  alg: ['signature'],
  header_key: ['signature'],
  crit: ['signature'],
};

function expectVerdict(v: { verdict: Verdict; reason: string }, failed: Set<string>) {
  if (v.verdict === 'valid') {
    expect(v.reason).toBe('ok');
    expect([...failed]).toEqual([]);
    return;
  }
  expect(failed).toContain(v.reason);
  const others = [...failed].filter((r) => r !== v.reason);
  for (const r of others) expect(COMPANIONS[v.reason] ?? []).toContain(r);
}

describe('schemas', () => {
  test('every schema file is listed and compiles under JSON Schema 2020-12', () => {
    const files = readdirSync(join(HERE, 'schemas')).sort();
    expect(files).toEqual(SCHEMA_NAMES.map((n) => `${n}.schema.json`).sort());
  });

  // The JSON examples in the contract itself must validate.
  const doc = readFileSync(join(HERE, '..', 'dac-v1.md'), 'utf8');
  const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1] ?? ''));
  const example = (key: string) => blocks.find((b) => key in b) as Json;

  test('metadata example (DAC 4.2) validates', () => {
    expect(validators.metadata(example('dac_versions'))).toBe(true);
  });
  test('pushed request response example (DAC 5.1) validates', () => {
    expect(validators['par-response'](example('request_uri'))).toBe(true);
  });
  test('answer example (DAC 5.6) validates', () => {
    expect(validators.answer(example('result'))).toBe(true);
  });
  test('error bodies (DAC 5.1)', () => {
    expect(validators.error({ error: 'invalid_request' })).toBe(true);
    expect(validators.error({ error: 'slow_down' })).toBe(true);
    expect(validators.error({ error: 'invalid_request', detail: 'kid' })).toBe(false);
  });
  test('metadata without version 1 is rejected', () => {
    expect(validators.metadata({ ...example('dac_versions'), dac_versions: ['2'] })).toBe(false);
  });
});

describe('vectors', () => {
  test('keys.json is marked as test-only', () => {
    expect(JSON.stringify(keys)).toContain('TEST ONLY');
  });

  test('every vector carries the fixed now', () => {
    for (const v of [...messages, ...answers]) expect(v.now).toBe(keys.now);
  });

  test('header and payload fields match the JWS', () => {
    for (const v of [...messages, ...answers]) {
      expect(decode(v.jws)).toEqual({ header: v.header, payload: v.payload });
    }
  });

  test('vector names are unique', () => {
    expect(new Set(messages.map((v) => v.name)).size).toBe(messages.length);
    expect(new Set(answers.map((v) => v.name)).size).toBe(answers.length);
  });

  for (const s of subjects) {
    test(`subject ${JSON.stringify(s.input.slice(0, 40))}`, () => {
      expect(normaliseIndependently(s.input)).toBe(s.normalised);
      if (s.normalised === null) {
        expect(subjectIsNormalised(s.input)).toBe(false);
        return;
      }
      expect(subjectIsNormalised(s.normalised)).toBe(true);
      expect(normaliseIndependently(s.normalised)).toBe(s.normalised);
      expect(validators.lookup({ ...lookupBase(), subject: s.normalised })).toBe(true);
    });
  }

  for (const v of messages) {
    test(`message ${v.verdict}: ${v.name}`, async () => {
      expectVerdict(v, await judgeMessage(v));
    });
  }

  for (const v of answers) {
    test(`answer ${v.verdict}: ${v.name}`, async () => {
      expectVerdict(v, await judgeAnswer(v));
    });
  }
});

describe('generator', () => {
  // Formats change only with a version: the committed vectors must be exactly
  // what the generator produces, except for the randomised ES256 signatures.
  test('regenerating gives the committed vectors except signatures', () => {
    const out = mkdtempSync(join(tmpdir(), 'dac-vectors-'));
    try {
      const run = Bun.spawnSync([
        'bun',
        'run',
        join(HERE, '..', '..', 'scripts', 'generate-dac-vectors.ts'),
        out,
      ]);
      expect(run.exitCode).toBe(0);
      const stripSignatures = (text: string) =>
        JSON.parse(text, (k, v) => (k === 'jws' ? (v as string).replace(/\.[^.]*$/, '.') : v));
      for (const f of ['keys.json', 'subjects.json', 'messages.json', 'answers.json']) {
        const fresh = readFileSync(join(out, f), 'utf8');
        expect(stripSignatures(fresh)).toEqual(stripSignatures(read('vectors', f)));
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('coverage required by the plan (Task 2.1)', () => {
  const names = (vs: Array<{ name: string }>) => vs.map((v) => v.name);
  const reasons = (vs: Array<{ reason: string; verdict: Verdict }>) =>
    new Set(vs.filter((v) => v.verdict === 'invalid').map((v) => v.reason));

  test('messages', () => {
    for (const c of ['iss', 'aud', 'iat', 'exp', 'jti', 'return_uri', 'state']) {
      expect(names(messages)).toContain(`request without ${c}`);
    }
    for (const r of [
      'alg',
      'typ',
      'header_key',
      'crit',
      'lifetime',
      'iat_future',
      'jti',
      'state',
      'subject_and_confirm_email',
    ]) {
      expect(reasons(messages)).toContain(r);
    }
    for (const h of ['jwk', 'jku', 'x5u', 'x5c']) expect(names(messages)).toContain(`${h} header`);
    for (const n of [
      'exp 121 s after iat',
      'iat 31 s in the future',
      'request iat 29 s in the future',
      'jti 15 characters',
      'jti 65 characters',
      'state 15 characters',
      'state 257 characters',
    ]) {
      expect(names(messages)).toContain(n);
    }
  });

  test('answers', () => {
    for (const r of ['extra_claim', 'aud', 'answer_lifetime'])
      expect(reasons(answers)).toContain(r);
  });

  test('subjects', () => {
    const map = new Map(subjects.map((s) => [s.input, s.normalised]));
    expect(map.get('Email:A@B.org')).toBe('email:a@b.org');
    expect(map.get('GitHub:583231')).toBe('github:583231');
    expect(map.get('account:AbC')).toBe('account:AbC');
    expect(map.get('email:ÄRGER@example.org')).toBe('email:ärger@example.org');
    expect(map.get('email:')).toBeNull();
    expect(subjects.some((s) => utf8Bytes(s.input) === 321 && s.normalised === null)).toBe(true);
  });
});

function lookupBase(): Json {
  return {
    iss: keys.app.app_id,
    aud: keys.issuer,
    iat: keys.now,
    exp: keys.now + 120,
    jti: 'abcdefghijklmnop',
  };
}
