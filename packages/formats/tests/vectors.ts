// SPDX-License-Identifier: AGPL-3.0-or-later
// Loads the checked-in v1 vectors for the tests.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const VECTORS_DIR = join(import.meta.dir, '..', 'vectors', 'v1');

// biome-ignore lint/suspicious/noExplicitAny: vector files are untyped JSON
export function loadVectors(name: string): any {
  return JSON.parse(readFileSync(join(VECTORS_DIR, name), 'utf8'));
}
