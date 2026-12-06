// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One binary, several commands (spec 8.2):
//   herodes serve                                   run the service (default)
//   herodes check-config                            validate the configuration and its environment
//   herodes generate-secret                         print a new tenant secret
//   herodes generate-signing-key [--tenant t] [--kid k]   print a signing key set, one active key
//   herodes rotate-secret --tenant t                print a new tenant secret and what rotating means
//   herodes stats [--tenant t] [--days n]           print the daily statistics
//   herodes delete --tenant t --subject s [--app a] delete what is stored under a subject
//   herodes bench-kdf [--runs n]                    time Argon2id on this host
//   herodes healthcheck                             exit 0 when the local server answers /healthz
// Fail closed (CLAUDE.md rule 9): an invalid configuration means no server.

import { Core, ConfigError as CoreConfigError, loadConfig } from '@herodes/core';
import { createApp } from './app.js';
import {
  benchKdf,
  checkConfig,
  deleteCommand,
  generateSecret,
  generateSigningKey,
  rotateSecret,
  stats,
} from './cli.js';
import { connectDb } from './db.js';
import { driverRegistry, mockEnabled } from './drivers.js';
import { ConfigError, readConfigText, readPort, readUrl, readVersion } from './env.js';
import { notFound } from './http.js';
import { logError, logStatic } from './log.js';
import { smtpMailers } from './mailer.js';
import { connectRedis } from './redis.js';

type Env = Record<string, string | undefined>;

async function serve(env: Env): Promise<number> {
  const port = readPort(env);
  const version = readVersion(env);
  const drivers = driverRegistry(env);
  const config = loadConfig(readConfigText(env), env, drivers);
  const mongoUrl = readUrl(env, 'HERODES_MONGO_URL');
  const redis = connectRedis(readUrl(env, 'HERODES_REDIS_URL'));
  const { db } = await connectDb(mongoUrl);
  const core = await Core.create({
    config,
    drivers,
    redis,
    db,
    mailer: smtpMailers(),
    onStatsError: (err) => logError('stats', err),
  });
  const app = createApp({ version, core, trustProxy: env.HERODES_TRUST_PROXY === 'true' });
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
  // Zero logging (S7): an error nobody caught must not reach stderr with its
  // message or stack, which could hold request data. Only its class is logged.
  process.on('unhandledRejection', (err) => logError('unhandled rejection', err));
  process.on('uncaughtException', (err) => {
    logError('uncaught exception', err);
    process.exit(1); // state unknown: let the container restart
  });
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
      case 'rotate-secret':
        return rotateSecret(argv.slice(1));
      case 'stats':
        return await stats(argv.slice(1), env);
      case 'delete':
        return await deleteCommand(argv.slice(1), env);
      case 'bench-kdf':
        return await benchKdf(argv.slice(1));
      case 'healthcheck':
        return await healthcheck(env);
      default:
        process.stderr.write(
          'usage: herodes [serve|check-config|generate-secret|generate-signing-key|rotate-secret|stats|delete|bench-kdf|healthcheck]\n',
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
