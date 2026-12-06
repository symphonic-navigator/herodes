// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Plan task 11.2: every key of the configuration schema appears in the README's
// configuration table, so the documentation cannot fall behind the schema.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..', '..');
const schema = JSON.parse(
  readFileSync(join(root, 'packages/core/src/config/schema.json'), 'utf8'),
) as Record<string, unknown>;
const readme = readFileSync(join(root, 'README.md'), 'utf8');

function keys(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const n of node) keys(n, out);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const obj = node as Record<string, unknown>;
  const props = obj.properties;
  if (typeof props === 'object' && props !== null) {
    // `false` marks a forbidden key (the private part `d` of an app key), not a setting.
    for (const [k, v] of Object.entries(props)) if (v !== false) out.add(k);
  }
  for (const v of Object.values(obj)) keys(v, out);
}

describe('README configuration table', () => {
  const section = readme.slice(
    readme.indexOf('## Configuration'),
    readme.indexOf('## Running locally'),
  );
  const names = new Set<string>();
  keys(schema, names);

  test('the schema has keys and the README has the section', () => {
    expect(names.size).toBeGreaterThan(30);
    expect(section.length).toBeGreaterThan(1000);
  });

  for (const name of [...names].sort()) {
    test(`documents ${name}`, () => {
      // A backticked key path holding the name as one segment, e.g. `tenants.<t>.smtp.urlEnv`.
      const re = new RegExp(`\`[^\`\\n]*\\b${name}(?=[\`.[])`);
      expect(re.test(section)).toBe(true);
    });
  }
});
