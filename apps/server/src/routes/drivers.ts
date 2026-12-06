// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Driver callbacks and webhooks, only under /t/<tenant>/drivers/<id>/ (spec 6.3).

import type { Core } from '@herodes/core';
import type { Hono } from 'hono';
import { notFound } from '../http.js';
import { clientAddress, limitApi } from '../limits.js';

/**
 * Driver routes count against the API limit, not the browser one: provider
 * webhooks and a verifier sidecar share few addresses among many flows.
 */
export function registerDriverRoutes(app: Hono, core: Core, trustProxy: boolean): void {
  app.on(['GET', 'POST'], '/t/:tenant/drivers/:driver/*', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    const driver = c.req.param('driver');
    const routes = tenant?.routes.get(driver);
    if (!tenant || !routes) return notFound();
    const limited = await limitApi(core, tenant, clientAddress(c, trustProxy));
    if (limited) return limited;
    const prefix = `/t/${tenant.id}/drivers/${driver}`;
    const path = new URL(c.req.url).pathname.slice(prefix.length);
    const handler = (c.req.method === 'POST' ? routes.post : routes.get).get(path);
    return handler ? handler(c.req.raw) : notFound();
  });
}
