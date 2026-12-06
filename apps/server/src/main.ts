// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One binary, several commands:
//   herodes serve         run the service (default)
//   herodes healthcheck   exit 0 when the local server answers /healthz

import { createApp } from './app.js';
import { ConfigError, readPort, readVersion } from './env.js';
import { notFound } from './http.js';
import { logError, logStatic } from './log.js';

type Env = Record<string, string | undefined>;

async function serve(env: Env): Promise<number> {
  const port = readPort(env);
  const version = readVersion(env);
  const app = createApp({ version });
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
      case 'healthcheck':
        return await healthcheck(env);
      default:
        process.stderr.write('usage: herodes [serve|healthcheck]\n');
        return 2;
    }
  } catch (err) {
    if (err instanceof ConfigError) process.stderr.write(`herodes: ${err.message}\n`);
    else logError(command, err);
    return 1;
  }
}
