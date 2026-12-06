// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One binary, several commands:
//   herodes serve          run the service (default)
//   herodes check-config   validate the configuration file and its environment, then exit
//   herodes generate-secret                 print a new tenant secret
//   herodes generate-signing-key [--kid k]  print a signing key set with one active key
//   herodes healthcheck    exit 0 when the local server answers /healthz
// The rest of the CLI (spec 8.2) follows in milestone 7.
// Fail closed (CLAUDE.md rule 9): an invalid configuration means no server.

import { Core, ConfigError as CoreConfigError, loadConfig } from '@herodes/core';
import { exportJWK, generateKeyPair } from 'jose';
import { createApp } from './app.js';
import { connectDb } from './db.js';
import { driverRegistry, mockEnabled } from './drivers.js';
import { ConfigError, readConfigText, readPort, readUrl, readVersion } from './env.js';
import { notFound } from './http.js';
import { logError, logStatic } from './log.js';
import { smtpMailers } from './mailer.js';
import { connectRedis } from './redis.js';

type Env = Record<string, string | undefined>;

/** Prints a value meant for the environment. Secrets go to stdout only on the operator's request. */
function printValue(value: string): number {
  process.stdout.write(`${value}\n`);
  return 0;
}

function generateSecret(): number {
  return printValue(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'));
}

async function generateSigningKey(argv: string[]): Promise<number> {
  const at = argv.indexOf('--kid');
  const kid = at >= 0 ? argv[at + 1] : `k-${new Date().toISOString().slice(0, 10)}`;
  if (!kid || !/^[A-Za-z0-9._-]{1,64}$/.test(kid))
    throw new ConfigError('--kid must match [A-Za-z0-9._-]{1,64}');
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const { kty, crv, x, y, d } = await exportJWK(privateKey);
  return printValue(JSON.stringify([{ kid, state: 'active', kty, crv, x, y, d }]));
}

function checkConfig(env: Env): number {
  loadConfig(readConfigText(env), env, driverRegistry(env));
  logStatic('configuration ok');
  return 0;
}

async function serve(env: Env): Promise<number> {
  const port = readPort(env);
  const version = readVersion(env);
  const drivers = driverRegistry(env);
  const config = loadConfig(readConfigText(env), env, drivers);
  const mongoUrl = readUrl(env, 'HERODES_MONGO_URL');
  const redis = connectRedis(readUrl(env, 'HERODES_REDIS_URL'));
  const { db } = await connectDb(mongoUrl);
  const core = await Core.create({ config, drivers, redis, db, mailer: smtpMailers() });
  const app = createApp({ version, core });
  if (mockEnabled(env)) logStatic('mock driver enabled: for development only, it confirms anyone');
  const server = Bun.serve({
    port,
    hostname: '0.0.0.0',
    fetch: app.fetch,
    error(err) {
      logError('server', err);
      return notFound();
    },
  });
  logStatic(`listening on port ${server.port}, version ${version}`);
  const stop = () => {
    server.stop();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return 0;
}

/** Exits 0 when the server on `HERODES_PORT` answers `/healthz` with 200 within five seconds. */
export async function healthcheck(env: Env): Promise<number> {
  try {
    const port = readPort(env);
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, {
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? 0 : 1;
  } catch {
    return 1;
  }
}

/** Runs one command and returns its exit code. `serve` returns once the server listens. */
export async function main(argv: string[], env: Env = process.env): Promise<number> {
  const command = argv[0] ?? 'serve';
  try {
    switch (command) {
      case 'serve':
        return await serve(env);
      case 'check-config':
        return checkConfig(env);
      case 'generate-secret':
        return generateSecret();
      case 'generate-signing-key':
        return await generateSigningKey(argv.slice(1));
      case 'healthcheck':
        return await healthcheck(env);
      default:
        process.stderr.write(
          'usage: herodes [serve|check-config|generate-secret|generate-signing-key|healthcheck]\n',
        );
        return 2;
    }
  } catch (err) {
    // Both carry static, value-free messages by construction.
    if (err instanceof ConfigError || err instanceof CoreConfigError) {
      process.stderr.write(`herodes: ${err.message}\n`);
    } else logError(command, err);
    return 1;
  }
}
