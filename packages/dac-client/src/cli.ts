#!/usr/bin/env bun
// SPDX-License-Identifier: MIT
//
// dac-client generate-app-key --kid <kid>
// Prints {"privateJwk": ..., "publicJwk": ...} as JSON on stdout.

import { DacUsageError } from './errors';
import { generateAppKey } from './keygen';

const USAGE = 'usage: dac-client generate-app-key --kid <kid>\n';

export async function main(argv: string[]): Promise<number> {
  const [command, flag, kid, ...rest] = argv;
  if (command !== 'generate-app-key' || flag !== '--kid' || kid === undefined || rest.length) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const pair = await generateAppKey(kid);
    process.stdout.write(`${JSON.stringify(pair, null, 2)}\n`);
    process.stderr.write(
      'Keep privateJwk in the app server secrets; register publicJwk with the age check service.\n',
    );
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof DacUsageError ? e.message : 'key generation failed'}\n`);
    return 2;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
