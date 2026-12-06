// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

/** Configuration problems at start-up; the message names the variable, never its value. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** The port the server listens on: `HERODES_PORT`, default 8080. */
export function readPort(env: Env = process.env): number {
  const raw = env.HERODES_PORT;
  if (raw === undefined || raw === '') return 8080;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new ConfigError('HERODES_PORT must be a port number');
  }
  return n;
}

/**
 * The version string: `HERODES_VERSION` if set, else the line the image build
 * wrote to `/app/VERSION` (`0.1.0-pre.12 (abc1234, 2026-12-06T12:00:00Z)`),
 * else `0.0.0-dev`.
 */
export function readVersion(env: Env = process.env, file = '/app/VERSION'): string {
  const fromEnv = env.HERODES_VERSION?.trim();
  if (fromEnv) return fromEnv;
  try {
    const text = readFileSync(file, 'utf8').trim();
    if (text) return text;
  } catch {
    // No version file outside the image.
  }
  return '0.0.0-dev';
}

/** The configuration file: `HERODES_CONFIG`, default `/config/herodes.yaml` (spec 8.1). */
export function readConfigText(env: Env = process.env): string {
  const path = env.HERODES_CONFIG?.trim() || '/config/herodes.yaml';
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError('the configuration file (HERODES_CONFIG) cannot be read');
  }
}

/** A required connection URL; the message names the variable, never the value. */
export function readUrl(env: Env, name: 'HERODES_MONGO_URL' | 'HERODES_REDIS_URL'): string {
  const v = env[name]?.trim();
  if (!v) throw new ConfigError(`${name} must be set`);
  return v;
}
