// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The operator commands of spec 8.2 besides `serve` and `healthcheck`.
// Every message is static or built from the operator's own arguments; none
// prints a configuration value, a secret from the environment, a subject or a
// record. Values meant for the environment (new secrets and keys) go to stdout
// because the operator asked for them; warnings go to stderr.

import { deleteForOperator, loadConfig, STAT_EVENTS, type StatRow, Stats } from '@herodes/core';
import { ARGON2_V1, deriveKeys } from '@herodes/formats';
import { exportJWK, generateKeyPair } from 'jose';
import { connectDb } from './db.js';
import { driverRegistry } from './drivers.js';
import { ConfigError, readConfigText, readUrl } from './env.js';
import { logStatic } from './log.js';

type Env = Record<string, string | undefined>;

const TENANT = /^[a-z0-9-]{1,32}$/;
const APP = /^[a-z0-9-]{1,64}$/;

/** The value after `--name`, or undefined. A flag given without a value is a usage error. */
export function flag(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = argv[at + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new ConfigError(`--${name} needs a value`);
  }
  return value;
}

function tenantFlag(argv: string[], required: true): string;
function tenantFlag(argv: string[], required: false): string | undefined;
function tenantFlag(argv: string[], required: boolean): string | undefined {
  const t = flag(argv, 'tenant');
  if (t === undefined) {
    if (required) throw new ConfigError('--tenant is required');
    return undefined;
  }
  if (!TENANT.test(t)) throw new ConfigError('--tenant must match [a-z0-9-]{1,32}');
  return t;
}

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function warn(line: string): void {
  process.stderr.write(`${line}\n`);
}

function newSecret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}

/** `generate-secret`: 32 random bytes, base64url, for a tenant's `secretEnv`. */
export function generateSecret(): number {
  print(newSecret());
  return 0;
}

/**
 * `generate-signing-key [--tenant t] [--kid k]`: a signing key set with one
 * active key, for a tenant's `signingKeysEnv` (spec 4.4). The kid defaults
 * to `<tenant>-<date>`.
 */
export async function generateSigningKey(argv: string[]): Promise<number> {
  const tenant = tenantFlag(argv, false);
  const date = new Date().toISOString().slice(0, 10);
  const kid = flag(argv, 'kid') ?? `${tenant ?? 'k'}-${date}`;
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid)) {
    throw new ConfigError('--kid must match [A-Za-z0-9._-]{1,64}');
  }
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const { kty, crv, x, y, d } = await exportJWK(privateKey);
  print(JSON.stringify([{ kid, state: 'active', kty, crv, x, y, d }]));
  return 0;
}

/** `rotate-secret --tenant t`: a new secret, and what rotating it means (spec 4.5). */
export function rotateSecret(argv: string[]): number {
  const tenant = tenantFlag(argv, true);
  warn(
    [
      `Warning: rotating the secret of tenant "${tenant}" makes every record of that tenant unfindable.`,
      'Everyone verifies again; there is no migration. Old records expire by their TTL.',
      "Put the new secret below into the tenant's secretEnv variable and restart the server.",
      'Keep the new secret in your password manager and offline; losing it has the same effect.',
    ].join('\n'),
  );
  print(newSecret());
  return 0;
}

/** `check-config`: loads the file and its environment; prints only "ok" or the rule that failed. */
export function checkConfig(env: Env): number {
  loadConfig(readConfigText(env), env, driverRegistry(env));
  logStatic('configuration ok');
  return 0;
}

/** Formats statistics rows as a fixed-width table with a total line. */
export function statsTable(rows: StatRow[]): string {
  const head = ['day', 'tenant', 'app', ...STAT_EVENTS];
  const total = Object.fromEntries(STAT_EVENTS.map((e) => [e, 0])) as Record<string, number>;
  const lines = rows.map((r) => {
    for (const e of STAT_EVENTS) total[e] = (total[e] ?? 0) + r.counts[e];
    return [r.day, r.tenant, r.app, ...STAT_EVENTS.map((e) => String(r.counts[e]))];
  });
  lines.push(['total', '', '', ...STAT_EVENTS.map((e) => String(total[e]))]);
  const all = [head, ...lines];
  const widths = head.map((_, i) => Math.max(...all.map((l) => (l[i] ?? '').length)));
  return all
    .map((l) =>
      l
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

/** `stats [--tenant t] [--days n]`: the daily counts of spec 5.6; needs only MongoDB. */
export async function stats(argv: string[], env: Env, now = Date.now()): Promise<number> {
  const tenant = tenantFlag(argv, false);
  const daysRaw = flag(argv, 'days') ?? '30';
  const days = Number(daysRaw);
  if (!Number.isInteger(days) || days < 1 || days > 400) {
    throw new ConfigError('--days must be a whole number from 1 to 400');
  }
  const { client, db } = await connectDb(readUrl(env, 'HERODES_MONGO_URL'));
  try {
    const rows = await new Stats(db).read(tenant, days, Math.floor(now / 1000));
    print(statsTable(rows));
    return 0;
  } finally {
    await client.close();
  }
}

/**
 * `delete --tenant t --subject s [--app a]` (spec 5.7). Prints the same line
 * whether or not a record existed.
 */
export async function deleteCommand(argv: string[], env: Env): Promise<number> {
  const tenant = tenantFlag(argv, true);
  const subject = flag(argv, 'subject');
  if (subject === undefined) throw new ConfigError('--subject is required');
  const app = flag(argv, 'app');
  if (app !== undefined && !APP.test(app))
    throw new ConfigError('--app must match [a-z0-9-]{1,64}');
  const config = loadConfig(readConfigText(env), env, driverRegistry(env));
  const { client, db } = await connectDb(readUrl(env, 'HERODES_MONGO_URL'));
  try {
    await deleteForOperator(config, tenant, db, subject, app);
  } finally {
    await client.close();
  }
  print('done: nothing is stored under this subject any more');
  return 0;
}

/** Percentile by nearest rank over sorted values. */
function percentile(sorted: number[], p: number): number {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] as number;
}

/** `bench-kdf [--runs n]`: Argon2id timing for ARGON2_V1 on this host (spec 4.2, spike 1C). */
export async function benchKdf(argv: string[]): Promise<number> {
  const runs = Number(flag(argv, 'runs') ?? '20');
  if (!Number.isInteger(runs) || runs < 1 || runs > 1000) {
    throw new ConfigError('--runs must be a whole number from 1 to 1000');
  }
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const input = crypto.getRandomValues(new Uint8Array(48));
    const t0 = performance.now();
    await deriveKeys(input, secret);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const ms = (v: number) => `${v.toFixed(1)} ms`;
  print(
    `argon2id m=${ARGON2_V1.m} KiB t=${ARGON2_V1.t} p=${ARGON2_V1.p}, ${runs} runs: ` +
      `min ${ms(times[0] as number)}, median ${ms(percentile(times, 50))}, p95 ${ms(percentile(times, 95))}`,
  );
  return 0;
}
