#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later

import { main } from './main.js';

const code = await main(process.argv.slice(2));
// `serve` keeps running on its listener; every other command ends here.
if (code !== 0 || (process.argv[2] ?? 'serve') !== 'serve') process.exit(code);
