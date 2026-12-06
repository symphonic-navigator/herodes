// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The generator is deterministic: regenerating must reproduce the checked-in vectors byte
// for byte. A diff means a silent format change (CLAUDE.md rule 6).

import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VECTORS_DIR } from './vectors.js';

test('regenerated vectors equal the checked-in vectors', () => {
  const out = mkdtempSync(join(tmpdir(), 'herodes-format-vectors-'));
  try {
    const script = join(import.meta.dir, '..', '..', '..', 'scripts', 'generate-format-vectors.ts');
    const run = Bun.spawnSync([process.execPath, 'run', script, out]);
    expect(run.exitCode).toBe(0);
    const files = readdirSync(VECTORS_DIR).sort();
    expect(readdirSync(out).sort()).toEqual(files);
    for (const f of files) {
      expect(readFileSync(join(out, f), 'utf8')).toBe(readFileSync(join(VECTORS_DIR, f), 'utf8'));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
