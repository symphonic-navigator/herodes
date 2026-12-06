// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tidesson probes: `/healthz` for the container health check and Traefik,
// `/api/version` for the deployed version.

import type { Hono } from 'hono';
import { text } from '../http.js';

export function registerProbeRoutes(app: Hono, version: string): void {
  app.get('/healthz', () => text('ok\n'));
  app.get('/api/version', () => text(`${version}\n`));
}
