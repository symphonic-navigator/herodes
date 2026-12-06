// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Top-level request dispatch: probes, DAC metadata and endpoints, the hosted
// flow pages and driver callbacks. Without a core (no configuration loaded)
// only the probes answer.

import type { Core } from '@herodes/core';
import { Hono } from 'hono';
import { notFound } from './http.js';
import { logError } from './log.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerDacRoutes } from './routes/dac.js';
import { registerDriverRoutes } from './routes/drivers.js';
import { registerFlowRoutes } from './routes/flow.js';
import { registerProbeRoutes } from './routes/probes.js';
import { registerWellKnownRoutes } from './routes/wellknown.js';

export interface AppDeps {
  version: string;
  core?: Core;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  registerProbeRoutes(app, deps.version);
  if (deps.core) {
    registerWellKnownRoutes(app, deps.core);
    registerDacRoutes(app, deps.core);
    registerAssetRoutes(app);
    registerFlowRoutes(app, deps.core);
    registerDriverRoutes(app, deps.core);
  }
  app.notFound(() => notFound());
  app.onError((err) => {
    logError('request', err);
    return notFound();
  });
  return app;
}
