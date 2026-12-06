// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Builds the hosted pages' assets into src/generated/ (see src/assets.ts):
// the Tailwind stylesheet and the waiting page's script. Run before the
// server bundle, the tests and the end-to-end tests.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const out = join(root, 'src/generated');
mkdirSync(out, { recursive: true });

const css = Bun.spawnSync(
  [
    join(root, 'node_modules/.bin/tailwindcss'),
    '--input',
    join(root, 'src/pages/styles.css'),
    '--output',
    join(out, 'styles.css.txt'),
    '--minify',
  ],
  { cwd: root, stdout: 'ignore', stderr: 'inherit' },
);
if (css.exitCode !== 0) {
  process.stderr.write('build-assets: tailwindcss failed\n');
  process.exit(1);
}

const js = await Bun.build({
  entrypoints: [join(root, 'src/client/flow.ts')],
  target: 'browser',
  minify: true,
});
if (!js.success || !js.outputs[0]) {
  process.stderr.write('build-assets: client script failed\n');
  process.exit(1);
}
writeFileSync(join(out, 'flow.js.txt'), await js.outputs[0].text());
