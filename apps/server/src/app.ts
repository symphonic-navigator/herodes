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
import { registerDeleteRoutes } from './routes/delete.js';
import { registerDriverRoutes } from './routes/drivers.js';
import { registerFlowRoutes } from './routes/flow.js';
import { registerProbeRoutes } from './routes/probes.js';
import { registerWellKnownRoutes } from './routes/wellknown.js';

export interface AppDeps {
  version: string;
  core?: Core;
  /** Take the client address from `X-Forwarded-For` (behind a reverse proxy only). */
  trustProxy?: boolean;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  registerProbeRoutes(app, deps.version);
  if (deps.core) {
    const trustProxy = deps.trustProxy === true;
    registerWellKnownRoutes(app, deps.core, trustProxy);
    registerDacRoutes(app, deps.core, trustProxy);
    registerAssetRoutes(app);
    registerFlowRoutes(app, deps.core, trustProxy);
    registerDeleteRoutes(app, deps.core, trustProxy);
    registerDriverRoutes(app, deps.core, trustProxy);
  }
  app.notFound(() => notFound());
  app.onError((err) => {
    logError('request', err);
    return notFound();
  });
  return app;
}
