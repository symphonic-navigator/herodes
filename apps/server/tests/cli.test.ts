// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The CLI, spec 8.2: exit codes, and that no command prints a configuration
// value, a secret from the environment or a subject.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSigningKeys } from '@herodes/core';
import { main } from '../src/main.js';
import { type Harness, MONGO_BASE, startHarness, vouchedFlow } from './harness.js';

let h: Harness;
let dir: string;
let env: Record<string, string>;

beforeAll(async () => {
  h = await startHarness();
  dir = mkdtempSync(join(tmpdir(), 'herodes-cli-'));
  const path = join(dir, 'herodes.yaml');
  writeFileSync(path, h.configYaml);
  env = {
    ...h.env,
    HERODES_CONFIG: path,
    HERODES_ENABLE_MOCK_DRIVER: 'true',
    HERODES_MONGO_URL: `${MONGO_BASE}/${h.db.databaseName}`,
  };
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await h.stop();
});

/** Runs a command and returns its exit code and what it printed. */
async function run(argv: string[], e: Record<string, string | undefined> = env) {
  const out: string[] = [];
  const err: string[] = [];
  const o = process.stdout.write.bind(process.stdout);
  const r = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((c: string | Uint8Array) => {
    out.push(String(c));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => {
    err.push(String(c));
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await main(argv, e);
    return { code, out: out.join(''), err: err.join('') };
  } finally {
    process.stdout.write = o;
    process.stderr.write = r;
  }
}

/** Values from the configuration and environment that must never be printed. */
function secrets(): string[] {
  return [
    env.HERODES_ACME_SECRET as string,
    env.HERODES_ACME_SMTP_URL as string,
    'Acme Ltd',
    'acme.example/contact',
    'shop.example.com',
    JSON.parse(env.HERODES_ACME_SIGNING_KEYS as string)[0].d,
  ];
}

function assertQuiet(text: string): void {
  for (const s of secrets()) expect(text).not.toContain(s);
}

describe('CLI (spec 8.2)', () => {
  test('check-config: 0 for a good configuration, 1 for a bad one, no values printed', async () => {
    const ok = await run(['check-config']);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('configuration ok');
    assertQuiet(ok.out + ok.err);

    const noSecret = await run(['check-config'], { ...env, HERODES_ACME_SECRET: 'short' });
    expect(noSecret.code).toBe(1);
    expect(noSecret.err).toContain('tenant secret');
    assertQuiet(noSecret.out + noSecret.err);

    const bad = join(dir, 'bad.yaml');
    writeFileSync(bad, h.configYaml.replace('costCap:', 'costCapX:'));
    const invalid = await run(['check-config'], { ...env, HERODES_CONFIG: bad });
    expect(invalid.code).toBe(1);
    assertQuiet(invalid.out + invalid.err);
  });

  test('generate-secret prints 32 random bytes in base64url', async () => {
    const a = await run(['generate-secret']);
    const b = await run(['generate-secret']);
    expect(a.code).toBe(0);
    const value = a.out.trim();
    expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(value, 'base64url').length).toBe(32);
    expect(value).not.toBe(b.out.trim());
  });

  test('generate-signing-key prints a key set the server accepts', async () => {
    const r = await run(['generate-signing-key', '--tenant', 'acme']);
    expect(r.code).toBe(0);
    const set = loadSigningKeys(r.out.trim());
    expect(set.keys.length).toBe(1);
    expect(set.keys[0]?.state).toBe('active');
    expect(set.keys[0]?.kid).toMatch(/^acme-\d{4}-\d{2}-\d{2}$/);
    expect((await run(['generate-signing-key', '--kid', 'bad kid!'])).code).toBe(1);
  });

  test('rotate-secret prints a new secret and the warning of spec 4.5', async () => {
    const r = await run(['rotate-secret', '--tenant', 'acme']);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.err).toContain('makes every record of that tenant unfindable');
    expect(r.err).toContain('Everyone verifies again');
    expect((await run(['rotate-secret'])).code).toBe(1);
    expect((await run(['rotate-secret', '--tenant', 'Not Valid'])).code).toBe(1);
  });

  test('delete removes a record, and says the same when there was none', async () => {
    const subject = 'email:cli-delete@example.org';
    expect((await vouchedFlow(h, subject, 'mock:pass')).result).toBe('confirmed');
    expect(await h.client.lookup(subject)).toBe('confirmed');
    const r = await run(['delete', '--tenant', 'acme', '--subject', ` ${subject.toUpperCase()} `]);
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain('cli-delete');
    expect(await h.client.lookup(subject)).toBe('not_confirmed');
    const again = await run(['delete', '--tenant', 'acme', '--subject', subject]);
    expect(again.code).toBe(0);
    expect(again.out).toBe(r.out);
    assertQuiet(r.out + r.err);
  });

  test('delete of an account: subject needs --app, and only reaches that app', async () => {
    const subject = 'account:user-42';
    expect((await vouchedFlow(h, subject, 'mock:pass')).result).toBe('confirmed');
    expect((await run(['delete', '--tenant', 'acme', '--subject', subject])).code).toBe(1);
    expect(
      (await run(['delete', '--tenant', 'acme', '--subject', subject, '--app', 'other'])).code,
    ).toBe(0);
    expect(await h.client.lookup(subject)).toBe('confirmed');
    expect(
      (await run(['delete', '--tenant', 'acme', '--subject', subject, '--app', 'shop'])).code,
    ).toBe(0);
    expect(await h.client.lookup(subject)).toBe('not_confirmed');
  });

  test('delete refuses an unknown tenant or an invalid subject', async () => {
    expect((await run(['delete', '--tenant', 'nobody', '--subject', 'email:a@b.org'])).code).toBe(
      1,
    );
    const bad = await run(['delete', '--tenant', 'acme', '--subject', 'nonsense']);
    expect(bad.code).toBe(1);
    expect(bad.err).not.toContain('nonsense');
  });

  test('stats prints the daily counts', async () => {
    await vouchedFlow(h, 'email:stats@example.org', 'mock:pass');
    const now = h.clock.now();
    const { stats } = await import('../src/cli.js');
    const out: string[] = [];
    const o = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((c: string | Uint8Array) => {
      out.push(String(c));
      return true;
    }) as typeof process.stdout.write;
    try {
      expect(await stats(['--tenant', 'acme', '--days', '2'], env, now)).toBe(0);
    } finally {
      process.stdout.write = o;
    }
    const text = out.join('');
    expect(text).toContain('flow_started');
    expect(text).toMatch(/2026-12-06\s+acme\s+shop\s+\d+\s+\d+/);
    expect(text).toContain('total');
    expect((await run(['stats', '--days', '0'])).code).toBe(1);
  });

  test('bench-kdf prints min, median and p95', async () => {
    const r = await run(['bench-kdf', '--runs', '3']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(
      /argon2id m=65536 KiB t=2 p=1, 3 runs: min [\d.]+ ms, median [\d.]+ ms, p95 [\d.]+ ms/,
    );
  });

  test('an unknown command prints the usage and exits 2', async () => {
    const r = await run(['frobnicate']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage: herodes');
  });
});
