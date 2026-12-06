// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Generates the Herodes format v1 test vectors in packages/formats/vectors/v1/ from fixed
// inputs. Run: bun run scripts/generate-format-vectors.ts
//
// Written straight from spec 3.3 and 4.1 to 4.3, without importing @herodes/formats, so the
// vectors check the package instead of repeating it. HMAC, HKDF and Argon2id come from
// node:crypto; XChaCha20-Poly1305 (not in node:crypto) from @noble/ciphers. Every nonce is
// fixed, so the output is byte for byte deterministic and the test suite regenerates and
// compares it.

import { argon2Sync, createHmac, hkdfSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

// An optional argument lets the test suite regenerate into a scratch directory.
const OUT =
  process.argv[2] ??
  join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'formats', 'vectors', 'v1');

const ARGON2_V1 = { m: 65536, t: 2, p: 1, len: 32 };
const DAY = 86_400;

const hex = (b: Uint8Array | Buffer): string => Buffer.from(b).toString('hex');
const b64u = (b: Uint8Array | Buffer): string => Buffer.from(b).toString('base64url');
const utf8 = (s: string): Buffer => Buffer.from(s, 'utf8');
const nul = (...fields: (string | Uint8Array)[]): Buffer =>
  Buffer.concat(
    fields.flatMap((f, i) => [
      ...(i > 0 ? [Buffer.from([0])] : []),
      typeof f === 'string' ? utf8(f) : Buffer.from(f),
    ]),
  );
// Deterministic test bytes: n bytes counting up from `start`.
const seq = (n: number, start: number): Buffer =>
  Buffer.from(Array.from({ length: n }, (_, i) => (start + i) & 0xff));
const hmac = (key: Uint8Array, msg: Uint8Array): Buffer =>
  createHmac('sha256', key).update(msg).digest();
const hkdf = (ikm: Uint8Array, salt: Uint8Array, info: string): Buffer =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, 32));

function write(name: string, data: unknown): void {
  writeFileSync(join(OUT, name), `${JSON.stringify(data, null, 2)}\n`);
}

mkdirSync(OUT, { recursive: true });

const NOTE = 'TEST ONLY. Every secret and key here is public. Never use them outside tests.';
const SECRET_A = seq(32, 0x00);
const SECRET_B = seq(32, 0x80);

// ---------- derive.json (spec 4.1, 4.2) ----------

function derive(tenant: string, scope: string, subject: string, secret: Buffer) {
  const input = nul('herodes/v1/id', tenant, scope, subject);
  const salt = hmac(secret, utf8('herodes/v1/argon2-salt'));
  const k = argon2Sync('argon2id', {
    message: input,
    nonce: salt,
    parallelism: ARGON2_V1.p,
    passes: ARGON2_V1.t,
    memory: ARGON2_V1.m,
    tagLength: ARGON2_V1.len,
  });
  return {
    input_hex: hex(input),
    argon2_salt_hex: hex(salt),
    lookup_id_hex: hex(hkdf(k, secret, 'herodes/v1/lookup')),
    content_key_hex: hex(hkdf(k, secret, 'herodes/v1/content')),
  };
}

const deriveCases = [
  {
    name: 'email',
    tenant: 'acme',
    app_id: 'shop',
    subject: 'email:anna@example.org',
    secret: SECRET_A,
  },
  {
    name: 'email, other tenant',
    tenant: 'beta',
    app_id: 'shop',
    subject: 'email:anna@example.org',
    secret: SECRET_B,
  },
  {
    name: 'email, other app (no scope)',
    tenant: 'acme',
    app_id: 'forum',
    subject: 'email:anna@example.org',
    secret: SECRET_A,
  },
  {
    name: 'non-ASCII email',
    tenant: 'acme',
    app_id: 'shop',
    subject: 'email:ärger@example.org',
    secret: SECRET_A,
  },
  {
    name: 'provider subject',
    tenant: 'acme',
    app_id: 'shop',
    subject: 'discord:80351110224678912',
    secret: SECRET_A,
  },
  { name: 'account, app p', tenant: 'acme', app_id: 'p', subject: 'account:x', secret: SECRET_A },
  { name: 'account, app q', tenant: 'acme', app_id: 'q', subject: 'account:x', secret: SECRET_A },
].map(({ secret, ...c }) => {
  const scope = c.subject.startsWith('account:') ? c.app_id : '';
  return {
    ...c,
    scope,
    tenant_secret_hex: hex(secret),
    ...derive(c.tenant, scope, c.subject, secret),
  };
});

write('derive.json', {
  _note: NOTE,
  format: 'herodes/v1',
  argon2: ARGON2_V1,
  cases: deriveCases,
});

// ---------- record.json (spec 4.3) ----------

function seal(
  json: string,
  key: Uint8Array,
  tenant: string,
  lookupId: Uint8Array,
  nonce: Uint8Array,
) {
  const plaintext = Buffer.alloc(128);
  utf8(json).copy(plaintext);
  const aad = nul('herodes/v1/record', tenant, lookupId);
  const ct = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
  return {
    plaintext_hex: hex(plaintext),
    aad_hex: hex(aad),
    record_hex: hex(Buffer.concat([Buffer.from([1]), nonce, ct])),
  };
}

const R_KEY = seq(32, 0x20);
const R_LOOKUP = seq(32, 0x40);
const R_TENANT = 'acme';

const recordCases = [
  {
    name: 'confirmed',
    content: { k: 'c', th: 18, at: 1796558400, m: 'eudi:av-app', a: 'verified', p: 'eu' },
    json: '{"k":"c","th":18,"at":1796558400,"m":"eudi:av-app","a":"verified","p":"eu"}',
  },
  {
    name: 'confirmed, longest allowed method and profile',
    content: {
      k: 'c',
      th: 18,
      at: 9999999999,
      m: 'abcdefghijkl:abcdefghijklmnopqrs',
      a: 'estimated',
      p: 'abcdefghijklmnopqrstuvwx',
    },
    json: '{"k":"c","th":18,"at":9999999999,"m":"abcdefghijkl:abcdefghijklmnopqrs","a":"estimated","p":"abcdefghijklmnopqrstuvwx"}',
  },
  {
    name: 'blocked',
    content: { k: 'b', u: 1796644800 },
    json: '{"k":"b","u":1796644800}',
  },
  {
    name: 'blocked, paid block',
    content: { k: 'b', u: 1796644800, pu: 1799150400 },
    json: '{"k":"b","u":1796644800,"pu":1799150400}',
  },
].map((c, i) => {
  const nonce = seq(24, 0x60 + i * 24);
  return { ...c, nonce_hex: hex(nonce), ...seal(c.json, R_KEY, R_TENANT, R_LOOKUP, nonce) };
});

const goodRecord = Buffer.from(
  seal(recordCases[0]?.json ?? '', R_KEY, R_TENANT, R_LOOKUP, seq(24, 0x60)).record_hex,
  'hex',
);
const flipped = Buffer.from(goodRecord);
flipped[40] = (flipped[40] ?? 0) ^ 0x01;
const nonCanonical = seal(
  '{"th":18,"k":"c","at":1796558400,"m":"eudi:av-app","a":"verified","p":"eu"}',
  R_KEY,
  R_TENANT,
  R_LOOKUP,
  seq(24, 0xe0),
);
const badPadding = (() => {
  const plaintext = Buffer.alloc(128);
  utf8('{"k":"b","u":1796644800}').copy(plaintext);
  plaintext[127] = 0x20;
  const nonce = seq(24, 0xf0);
  const ct = xchacha20poly1305(R_KEY, nonce, nul('herodes/v1/record', R_TENANT, R_LOOKUP)).encrypt(
    plaintext,
  );
  return hex(Buffer.concat([Buffer.from([1]), nonce, ct]));
})();

write('record.json', {
  _note: NOTE,
  format: 'herodes/v1',
  length: 169,
  content_key_hex: hex(R_KEY),
  tenant: R_TENANT,
  lookup_id_hex: hex(R_LOOKUP),
  cases: recordCases,
  invalid: [
    {
      name: 'flipped ciphertext bit',
      record_hex: hex(flipped),
      tenant: R_TENANT,
      lookup_id_hex: hex(R_LOOKUP),
    },
    {
      name: 'wrong tenant',
      record_hex: hex(goodRecord),
      tenant: 'beta',
      lookup_id_hex: hex(R_LOOKUP),
    },
    {
      name: 'wrong lookup id',
      record_hex: hex(goodRecord),
      tenant: R_TENANT,
      lookup_id_hex: hex(seq(32, 0x41)),
    },
    {
      name: 'unknown version byte',
      record_hex: `02${hex(goodRecord).slice(2)}`,
      tenant: R_TENANT,
      lookup_id_hex: hex(R_LOOKUP),
    },
    {
      name: 'truncated',
      record_hex: hex(goodRecord.subarray(0, 168)),
      tenant: R_TENANT,
      lookup_id_hex: hex(R_LOOKUP),
    },
    {
      name: 'non-canonical key order',
      record_hex: nonCanonical.record_hex,
      tenant: R_TENANT,
      lookup_id_hex: hex(R_LOOKUP),
    },
    {
      name: 'non-zero padding',
      record_hex: badPadding,
      tenant: R_TENANT,
      lookup_id_hex: hex(R_LOOKUP),
    },
  ],
});

// ---------- expiry.json (spec 4.3, Review Focus 5) ----------

const dayAfter = (t: number): string =>
  new Date((Math.floor(t / DAY) + 1) * DAY * 1000).toISOString();
const MIDNIGHT = 1796515200; // 2026-12-06T00:00:00Z
const NOON = MIDNIGHT + 12 * 3600;
const confirmed = { k: 'c', th: 18, at: NOON, m: 'eudi:av-app', a: 'verified', p: 'eu' };

write('expiry.json', {
  _note: 'x is always the UTC midnight that starts the day after the deciding instant.',
  format: 'herodes/v1',
  cases: [
    {
      name: 'block',
      content: { k: 'b', u: NOON },
      opts: { reverifyDays: null, inactivityDays: 730, lastUse: NOON },
      x: dayAfter(NOON),
    },
    {
      name: 'block ending exactly at midnight',
      content: { k: 'b', u: MIDNIGHT },
      opts: { reverifyDays: null, inactivityDays: 730, lastUse: NOON },
      x: dayAfter(MIDNIGHT),
    },
    {
      name: 'block one second before midnight',
      content: { k: 'b', u: MIDNIGHT - 1 },
      opts: { reverifyDays: null, inactivityDays: 730, lastUse: NOON },
      x: dayAfter(MIDNIGHT - 1),
    },
    {
      name: 'paid block earlier than block',
      content: { k: 'b', u: NOON + 2 * DAY, pu: NOON },
      opts: { reverifyDays: null, inactivityDays: 730, lastUse: NOON },
      x: dayAfter(NOON + 2 * DAY),
    },
    {
      name: 'paid block later than block',
      content: { k: 'b', u: NOON, pu: NOON + 30 * DAY },
      opts: { reverifyDays: null, inactivityDays: 730, lastUse: NOON },
      x: dayAfter(NOON + 30 * DAY),
    },
    {
      name: 'confirmed, re-verification wins over inactivity',
      content: confirmed,
      opts: { reverifyDays: 365, inactivityDays: 730, lastUse: NOON + 100 * DAY },
      x: dayAfter(NOON + 365 * DAY),
    },
    {
      name: 'confirmed, inactivity',
      content: confirmed,
      opts: { reverifyDays: null, inactivityDays: 730, lastUse: NOON + 100 * DAY },
      x: dayAfter(NOON + 830 * DAY),
    },
    {
      name: 'confirmed, neither: far date',
      content: confirmed,
      opts: { reverifyDays: null, inactivityDays: null, lastUse: NOON },
      x: dayAfter(NOON + 3650 * DAY),
    },
  ],
});

// ---------- flow.json (spec 3.3) ----------

const FLOW_SECRET = seq(32, 0xa0);
const REF_KEY = seq(32, 0xc0);
const flowKey = hkdf(FLOW_SECRET, Buffer.alloc(0), 'herodes/v1/flow');
const sealFlow = (state: unknown, tenant: string, nonce: Uint8Array) => {
  const plaintext = Buffer.alloc(4096);
  utf8(JSON.stringify(state)).copy(plaintext);
  const ct = xchacha20poly1305(flowKey, nonce, nul('herodes/v1/flow', tenant)).encrypt(plaintext);
  return hex(Buffer.concat([Buffer.from([1]), nonce, ct]));
};
const shortState = {
  tenant: 'acme',
  app: 'shop',
  jti: 'b3f1c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  state: 'xyz',
  returnUri: 'https://shop.example.com/age/return',
  step: 'email',
};
const longState = {
  ...shortState,
  subject: 'email:anna@example.org',
  step: 'method',
  method: 'eudi:wallet',
  state: 'x'.repeat(300),
};

write('flow.json', {
  _note: NOTE,
  format: 'herodes/v1',
  flow_secret_hex: hex(FLOW_SECRET),
  flow_handle: b64u(hmac(FLOW_SECRET, utf8('herodes/v1/flow-handle'))),
  flow_key_hex: hex(flowKey),
  plaintext_length: 4096,
  length: 4137,
  cases: [
    {
      name: 'short state',
      tenant: 'acme',
      state: shortState,
      nonce_hex: hex(seq(24, 0x10)),
      blob_hex: sealFlow(shortState, 'acme', seq(24, 0x10)),
    },
    {
      name: 'long state',
      tenant: 'acme',
      state: longState,
      nonce_hex: hex(seq(24, 0x30)),
      blob_hex: sealFlow(longState, 'acme', seq(24, 0x30)),
    },
  ],
  reference: {
    key_hex: hex(REF_KEY),
    cases: [
      {
        driver: 'yoti',
        reference: 'sess_1234',
        handle: b64u(hmac(REF_KEY, nul('herodes/v1/reference', 'yoti', 'sess_1234'))),
      },
      {
        driver: 'didit',
        reference: 'sess_1234',
        handle: b64u(hmac(REF_KEY, nul('herodes/v1/reference', 'didit', 'sess_1234'))),
      },
    ],
  },
});

console.log(`format vectors written to ${OUT}`);
