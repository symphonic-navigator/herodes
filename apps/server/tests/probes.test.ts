// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { readVersion } from '../src/env.js';
import { healthcheck } from '../src/main.js';

const app = createApp({ version: readVersion({ HERODES_VERSION: '0.1.0-test (abc1234, now)' }) });

describe('probes', () => {
  test('GET /healthz answers ok', async () => {
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok\n');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  test('GET /api/version answers the version string', async () => {
    const res = await app.request('/api/version');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('0.1.0-test (abc1234, now)\n');
  });

  test('unknown paths get the one 404', async () => {
    const a = await app.request('/nope');
    const b = await app.request('/api/nope?x=1');
    expect(a.status).toBe(404);
    expect(b.status).toBe(404);
    expect(await a.text()).toBe('Not Found\n');
    expect(await b.text()).toBe('Not Found\n');
  });
});

describe('readVersion', () => {
  test('prefers HERODES_VERSION', () => {
    expect(readVersion({ HERODES_VERSION: ' 1.2.3 ' }, '/does/not/exist')).toBe('1.2.3');
  });

  test('reads the version file the image writes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'herodes-version-'));
    const file = join(dir, 'VERSION');
    writeFileSync(file, '0.1.0-pre.7 (abc1234, 2026-12-06T12:00:00Z)\n');
    expect(readVersion({}, file)).toBe('0.1.0-pre.7 (abc1234, 2026-12-06T12:00:00Z)');
  });

  test('falls back to 0.0.0-dev', () => {
    expect(readVersion({}, '/does/not/exist')).toBe('0.0.0-dev');
  });
});

describe('healthcheck', () => {
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch });
  });

  afterAll(() => {
    server.stop(true);
  });

  test('exits 0 against a running server', async () => {
    expect(await healthcheck({ HERODES_PORT: String(server.port) })).toBe(0);
  });

  test('exits 1 when nothing listens', async () => {
    const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
    const free = probe.port;
    probe.stop(true);
    expect(await healthcheck({ HERODES_PORT: String(free) })).toBe(1);
  });
});
