// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Test harness for every server test from milestone 5 on. It runs the real app
// in process with a configuration built in the test, a fresh MongoDB database,
// its own Redis key prefix, a fake clock, the mock driver, and the reference
// client talking to the app through an in-process fetch. Everything the server
// prints is captured for the no-leak test.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Core, FakeClock, loadConfig, seconds } from '@herodes/core';
import { createDacClient, type DacClient, MemoryJtiStore } from '@herodes/dac-client';
import { Redis } from 'ioredis';
import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { type Db, MongoClient } from 'mongodb';
import { stringify } from 'yaml';
import { createApp } from '../src/app.js';
import { driverRegistry } from '../src/drivers.js';
import { memoryMailers, type SentMail } from '../src/mailer.js';

export const MONGO_BASE = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017';
export const REDIS_BASE = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';
export const ORIGIN = 'https://age.example.org';
export const ISSUER = `${ORIGIN}/t/acme`;
export const RETURN_URI = 'https://shop.example.com/age/return';

const SPEC = join(import.meta.dir, '../../../spec/v1/vectors');
// biome-ignore lint/suspicious/noExplicitAny: vector files are untyped JSON
export const specJson = (name: string): any => JSON.parse(readFileSync(join(SPEC, name), 'utf8'));
export const vectorKeys = specJson('keys.json');

/** The vectors' fixed now, 2026-12-06T12:00:00Z. */
export const VECTOR_NOW = vectorKeys.now as number;

type Json = Record<string, unknown>;

async function newKey(kid: string): Promise<{ privateJwk: JWK; publicJwk: JWK }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const { kty, crv, x, y, d } = await exportJWK(privateKey);
  return { privateJwk: { kty, crv, x, y, d, kid }, publicJwk: { kty, crv, x, y } };
}

export interface Keys {
  service: JWK[];
  other: { privateJwk: JWK; publicJwk: JWK };
}

let cachedKeys: Keys | null = null;
export async function testKeys(): Promise<Keys> {
  cachedKeys ??= {
    service: [{ ...(await newKey('acme-2026-12')).privateJwk, state: 'active' } as JWK],
    other: await newKey('other-1'),
  };
  return cachedKeys;
}

/** The configuration every test starts from; `edit` may change it before it is loaded. */
export async function baseConfig(): Promise<Json> {
  const k = await testKeys();
  const app = vectorKeys.app;
  const pub = app.jwks.keys[0];
  return {
    publicUrl: ORIGIN,
    // The fake clock stands still, so every test of a file shares one window: limits are
    // lifted here and set back to the spec's table where a test is about them.
    rateLimits: Object.fromEntries(
      [
        'clientPerMinute',
        'clientApiPerMinute',
        'startPer10Minutes',
        'parPerMinute',
        'tokenPerMinute',
        'lookupPerMinute',
        'codesPerAddressPerHour',
        'codesPerClientPerHour',
        'paidPerClientPerDay',
        'paidPerIdentifierPerDay',
      ].map((k) => [k, 1_000_000]),
    ),
    tenants: {
      acme: {
        operator: 'Acme Ltd',
        regulation: 'EU rules on protecting minors online',
        complaintContact: 'https://acme.example/contact',
        privacyUrl: 'https://acme.example/privacy',
        feedbackUrl: null,
        secretEnv: 'HERODES_ACME_SECRET',
        signingKeysEnv: 'HERODES_ACME_SIGNING_KEYS',
        smtp: { urlEnv: 'HERODES_ACME_SMTP_URL', from: 'age-check@acme.example' },
        drivers: { mock: { slowMs: 200, costCap: { perDay: 20, perMonth: 300 } } },
        apps: {
          shop: {
            product: 'Acme Shop',
            maliciousCompliance: true,
            keys: [{ kid: app.kid, jwk: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y } }],
            returnUris: [RETURN_URI],
            defaultProfile: 'all',
            profiles: {
              all: {
                methods: ['mock:pass', 'mock:fail', 'mock:error', 'mock:slow'],
                fallback: ['mock:paid'],
              },
              eu: {
                euCertifiedOnly: true,
                zkpOnly: true,
                doubleBlindOnly: true,
                methods: ['mock:zkp'],
              },
            },
          },
          other: {
            product: 'Other',
            maliciousCompliance: false,
            keys: [{ kid: 'other-1', jwk: k.other.publicJwk }],
            returnUris: ['https://other.example.com/back'],
            defaultProfile: 'all',
            profiles: { all: { methods: ['mock:pass', 'mock:fail'] } },
          },
        },
      },
    },
  };
}

export async function baseEnv(): Promise<Record<string, string>> {
  const k = await testKeys();
  return {
    HERODES_ACME_SECRET: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      'base64url',
    ),
    HERODES_ACME_SIGNING_KEYS: JSON.stringify(k.service),
    HERODES_ACME_SMTP_URL: 'smtp://127.0.0.1:2525',
  };
}

/** Captures everything written to stdout and stderr while the tests run. */
class Capture {
  #chunks: string[] = [];
  #restore: Array<() => void> = [];

  start(): void {
    for (const stream of [process.stdout, process.stderr]) {
      const original = stream.write.bind(stream);
      stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
        this.#chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        // biome-ignore lint/suspicious/noExplicitAny: pass-through of the original signature
        return (original as any)(chunk, ...rest);
      }) as typeof stream.write;
      this.#restore.push(() => {
        stream.write = original;
      });
    }
  }

  stop(): void {
    for (const r of this.#restore.splice(0)) r();
  }

  text(): string {
    return this.#chunks.join('');
  }
}

export interface Harness {
  core: Core;
  clock: FakeClock;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  client: DacClient;
  otherClient: DacClient;
  db: Db;
  /** A Redis connection without the harness prefix, for inspection. */
  rawRedis: Redis;
  redisPrefix: string;
  derivations: () => number;
  output: () => string;
  /** Referer headers the listening server received (with `listen`). */
  referers: string[];
  /** Signed answers the token endpoint gave out, oldest first. */
  answers: string[];
  /** Mails sent so far, oldest first. */
  outbox: SentMail[];
  /** Makes the mailer fail while set. */
  failMail: (fail: boolean) => void;
  /** The server's origin: `https://age.example.org`, or `http://127.0.0.1:<port>` when listening. */
  origin: string;
  issuer: string;
  /** Flushes this harness's Redis keys, as a Redis restart would. */
  flushRedis: () => Promise<void>;
  /** The configuration file the core was loaded from, and its environment (for the CLI tests). */
  configYaml: string;
  env: Record<string, string>;
  stop: () => Promise<void>;
}

export interface HarnessOptions {
  edit?: (config: Json, env: Record<string, string>) => void;
  /** Serve over HTTP on a random loopback port (for a real browser). */
  listen?: boolean;
}

/** The latest code mailed to an address, or null. */
export function lastMailedCode(h: Harness, address: string): string | null {
  for (let i = h.outbox.length - 1; i >= 0; i--) {
    const m = h.outbox[i] as SentMail;
    if (m.to === address) return m.text.match(/\b(\d{6})\b/)?.[1] ?? null;
  }
  return null;
}

export async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const config = await baseConfig();
  const env = await baseEnv();
  let handler: (req: Request) => Response | Promise<Response> = () => new Response(null);
  const referers: string[] = [];
  const server = opts.listen
    ? Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: (req) => {
          const ref = req.headers.get('referer');
          if (ref) referers.push(ref);
          return handler(req);
        },
      })
    : null;
  const origin = server ? `http://127.0.0.1:${server.port}` : ORIGIN;
  config.publicUrl = origin;
  opts.edit?.(config, env);
  const capture = new Capture();
  capture.start();
  const drivers = driverRegistry({ ...env, HERODES_ENABLE_MOCK_DRIVER: 'true' });
  const configYaml = stringify(config);
  const loaded = loadConfig(configYaml, env, drivers);
  const mongo = new MongoClient(MONGO_BASE, { monitorCommands: false });
  await mongo.connect();
  const db = mongo.db(`herodes_test_${crypto.randomUUID().replace(/-/g, '')}`);
  const redisPrefix = `herodes-test:${crypto.randomUUID()}:`;
  const redis = new Redis(REDIS_BASE, { keyPrefix: redisPrefix, maxRetriesPerRequest: 3 });
  const rawRedis = new Redis(REDIS_BASE, { maxRetriesPerRequest: 3 });
  const clock = new FakeClock(VECTOR_NOW * 1000);
  let derivations = 0;
  const outbox: SentMail[] = [];
  let mailFails = false;
  const core = await Core.create({
    mailer: memoryMailers(outbox, () => mailFails),
    config: loaded,
    drivers,
    redis,
    db,
    clock,
    hooks: { onDerive: () => derivations++ },
  });
  const app = createApp({ version: 'test', core, trustProxy: true });
  handler = (req) => app.fetch(req);
  const issuer = `${origin}/t/acme`;
  const answers: string[] = [];
  const fetchApp = async (url: string, init: RequestInit = {}) => {
    const res = await app.fetch(new Request(url, init));
    if (url.endsWith('/dac/v1/token') && res.status === 200) answers.push(await res.clone().text());
    return res;
  };
  const now = () => seconds(clock);
  const client = createDacClient({
    issuer,
    appId: 'shop',
    privateJwk: vectorKeys.app.private_jwk,
    kid: vectorKeys.app.kid,
    jtiStore: new MemoryJtiStore({ now }),
    fetch: fetchApp as typeof fetch,
    now,
  });
  const k = await testKeys();
  const otherClient = createDacClient({
    issuer,
    appId: 'other',
    privateJwk: k.other.privateJwk,
    kid: 'other-1',
    jtiStore: new MemoryJtiStore({ now }),
    fetch: fetchApp as typeof fetch,
    now,
  });
  const flushRedis = async () => {
    const keys = await rawRedis.keys(`${redisPrefix}*`);
    if (keys.length > 0) await rawRedis.del(...keys);
  };
  return {
    core,
    clock,
    fetch: fetchApp,
    client,
    otherClient,
    db,
    rawRedis,
    redisPrefix,
    derivations: () => derivations,
    output: () => capture.text(),
    outbox,
    answers,
    referers,
    failMail: (fail) => {
      mailFails = fail;
    },
    origin,
    issuer,
    flushRedis,
    configYaml,
    env,
    stop: async () => {
      server?.stop(true);
      capture.stop();
      await flushRedis();
      await db.dropDatabase();
      await mongo.close();
      redis.disconnect();
      rawRedis.disconnect();
    },
  };
}

/**
 * One browser: keeps its cookie, never follows redirects. `client` sets the
 * address it comes from (the harness trusts X-Forwarded-For).
 */
export function browser(h: Harness, client?: string) {
  let cookie = '';
  const extra: Record<string, string> = client ? { 'x-forwarded-for': client } : {};
  const keep = (res: Response) => {
    const set = res.headers.get('set-cookie');
    if (set) {
      const pair = set.split(';')[0] ?? '';
      cookie = /Max-Age=0/.test(set) ? '' : pair;
    }
    return res;
  };
  const url = (path: string) => (path.startsWith('http') ? path : `${ORIGIN}${path}`);
  return {
    cookie: () => cookie,
    setCookie: (c: string) => {
      cookie = c;
    },
    async get(path: string): Promise<Response> {
      return keep(
        await h.fetch(url(path), { headers: { ...extra, ...(cookie ? { cookie } : {}) } }),
      );
    },
    async post(path: string, fields: Record<string, string> = {}): Promise<Response> {
      return keep(
        await h.fetch(url(path), {
          method: 'POST',
          headers: {
            ...extra,
            'content-type': 'application/x-www-form-urlencoded',
            ...(cookie ? { cookie } : {}),
          },
          body: new URLSearchParams(fields).toString(),
        }),
      );
    },
  };
}

export type Browser = ReturnType<typeof browser>;

/** The code from a 303 to the return URI, or null. */
export function codeFrom(res: Response): string | null {
  if (res.status !== 303) return null;
  const loc = res.headers.get('location') ?? '';
  if (
    !loc.startsWith(`${RETURN_URI}?code=`) &&
    !loc.startsWith('https://other.example.com/back?code=')
  ) {
    return null;
  }
  return new URL(loc).searchParams.get('code');
}

export interface FlowRun {
  b: Browser;
  requestJti: string;
  state: string;
}

/** Pushes a request with the client and opens `start` in a new browser. */
export async function startFlow(
  h: Harness,
  params: { subject?: string; profile?: string; state?: string; confirmEmail?: string } = {},
  client: DacClient = h.client,
  returnUri = RETURN_URI,
  from?: string,
): Promise<FlowRun & { start: Response; redirectUrl: string }> {
  const state = params.state ?? `state-${crypto.randomUUID()}`;
  const { redirectUrl, requestJti } = await client.startFlow({ returnUri, state, ...params });
  const b = browser(h, from);
  const start = await b.get(redirectUrl);
  return { b, requestJti, state, start, redirectUrl };
}

/**
 * A whole flow with a vouched subject and one mock method, ending at the
 * return URI. Returns the answer's result as the client verifies it.
 */
export async function vouchedFlow(
  h: Harness,
  subject: string,
  method: string,
  client: DacClient = h.client,
  returnUri = RETURN_URI,
): Promise<{ result: 'confirmed' | 'not_confirmed'; pages: string[] }> {
  const run = await startFlow(h, { subject }, client, returnUri);
  const pages: string[] = [];
  let res = await run.b.post('/t/acme/f/continue');
  if (res.status === 200) {
    const page = await res.text();
    pages.push(page);
    // Only a method choice leads on; any other page is followed by "Back".
    if (page.includes('name="method"')) res = await run.b.post('/t/acme/f/method', { method });
    if (res.status === 303) {
      res = await run.b.get(res.headers.get('location') as string);
      if (res.status === 303) res = await run.b.get(res.headers.get('location') as string);
    }
  }
  if (res.status === 200) {
    if (!res.bodyUsed) pages.push(await res.text());
    res = await run.b.post('/t/acme/f/back');
  }
  const code = codeFrom(res);
  if (!code) throw new Error(`flow did not return a code (status ${res.status})`);
  const result = await client.redeem(code, { requestJti: run.requestJti, state: run.state });
  return { result, pages };
}
