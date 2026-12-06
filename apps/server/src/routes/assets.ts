// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The hosted pages' stylesheet and script under their hashed names.

import type { Hono } from 'hono';
import { ASSETS } from '../assets.js';

export function registerAssetRoutes(app: Hono): void {
  for (const asset of Object.values(ASSETS)) {
    app.get(
      asset.path,
      () =>
        new Response(asset.body, {
          status: 200,
          headers: {
            'content-type': asset.type,
            'cache-control': 'public, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
            'cross-origin-resource-policy': 'same-origin',
          },
        }),
    );
  }
}
