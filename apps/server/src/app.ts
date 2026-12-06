// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Top-level request dispatch. Milestone 0 serves only the probes; the DAC API,
// hosted pages and driver callbacks join in later milestones.

import { Hono } from 'hono';
import { notFound } from './http.js';
import { logError } from './log.js';
import { registerProbeRoutes } from './routes/probes.js';

export interface AppDeps {
  version: string;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  registerProbeRoutes(app, deps.version);
  app.notFound(() => notFound());
  app.onError((err) => {
    logError('request', err);
    return notFound();
  });
  return app;
}
