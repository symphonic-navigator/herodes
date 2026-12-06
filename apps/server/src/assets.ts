// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The two static assets of the hosted pages: the stylesheet compiled from
// Tailwind and the waiting page's script. `scripts/build-assets.ts` writes
// them to src/generated/ (not in git) before the server is bundled; Bun
// embeds them as text, so the single-file bundle carries them. Each is served
// under a name with its content hash, cacheable for a year.

import script from './generated/flow.js.txt' with { type: 'text' };
import stylesheet from './generated/styles.css.txt' with { type: 'text' };

export interface Asset {
  path: string;
  body: string;
  type: string;
}

function hashed(prefix: string, ext: string, body: string, type: string): Asset {
  const hash = new Bun.CryptoHasher('sha256').update(body).digest('hex').slice(0, 16);
  return { path: `/assets/${prefix}-${hash}.${ext}`, body, type };
}

export const ASSETS = {
  stylesheet: hashed('s', 'css', stylesheet, 'text/css; charset=utf-8'),
  script: hashed('f', 'js', script, 'text/javascript; charset=utf-8'),
} as const;
