// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The DAC v1 server-to-server endpoints (DAC 5.1, 5.4, 5.5, 5.7). Every
// refusal is the same `invalid_request`; token, lookup and delete answer after
// their latency floor (spec 3.2, DAC 7).

import { Busy, type Core, InvalidRequest, SlowDown } from '@herodes/core';
import type { Hono } from 'hono';
import { withFloor } from '../floor.js';
import { busy, formField, invalidRequest, json, jwt, noContent, notFound } from '../http.js';
import { clientAddress, slowDown } from '../limits.js';
import { logError } from '../log.js';

/** Maps the core's refusals to their fixed answers; anything else is logged by class and refused alike. */
function refusal(err: unknown, where: string): Response {
  if (err instanceof Busy) return busy();
  if (err instanceof SlowDown) return slowDown();
  if (!(err instanceof InvalidRequest)) logError(where, err);
  return invalidRequest();
}

export function registerDacRoutes(app: Hono, core: Core, trustProxy: boolean): void {
  const { timing } = core.config;

  app.post('/t/:tenant/dac/v1/par', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    if (!tenant) return notFound();
    try {
      await core.limit(tenant, 'client_api', clientAddress(c, trustProxy));
      const raw = await formField(c.req.raw, 'request');
      if (raw === null) return invalidRequest();
      const { requestUri, expiresIn } = await core.par(tenant, raw);
      return json({ request_uri: requestUri, expires_in: expiresIn }, 201);
    } catch (err) {
      return refusal(err, 'par');
    }
  });

  app.post('/t/:tenant/dac/v1/token', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    if (!tenant) return notFound();
    return withFloor(timing.tokenFloorMs, timing.tokenJitterMs, async () => {
      try {
        await core.limit(tenant, 'client_api', clientAddress(c, trustProxy));
        const raw = await formField(c.req.raw, 'assertion');
        if (raw === null) return invalidRequest();
        return jwt(await core.token(tenant, raw));
      } catch (err) {
        return refusal(err, 'token');
      }
    });
  });

  app.post('/t/:tenant/dac/v1/lookup', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    if (!tenant) return notFound();
    return withFloor(timing.lookupFloorMs, timing.lookupJitterMs, async () => {
      try {
        await core.limit(tenant, 'client_api', clientAddress(c, trustProxy));
        const raw = await formField(c.req.raw, 'request');
        if (raw === null) return invalidRequest();
        return jwt(await core.lookup(tenant, raw));
      } catch (err) {
        return refusal(err, 'lookup');
      }
    });
  });

  app.post('/t/:tenant/dac/v1/delete', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    if (!tenant) return notFound();
    return withFloor(timing.lookupFloorMs, timing.lookupJitterMs, async () => {
      try {
        await core.limit(tenant, 'client_api', clientAddress(c, trustProxy));
        const raw = await formField(c.req.raw, 'request');
        if (raw === null) return invalidRequest();
        await core.delete(tenant, raw);
        return noContent();
      } catch (err) {
        return refusal(err, 'delete');
      }
    });
  });
}
