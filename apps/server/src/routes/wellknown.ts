// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tenant metadata and keys (DAC 4.2), following the RFC 8414 insertion rule.

import type { Core } from '@herodes/core';
import type { Hono } from 'hono';
import { notFound } from '../http.js';
import { clientAddress, limitApi } from '../limits.js';

function publicJson(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function registerWellKnownRoutes(app: Hono, core: Core, trustProxy: boolean): void {
  app.get('/.well-known/dac/t/:tenant', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    if (!tenant) return notFound();
    return (
      (await limitApi(core, tenant, clientAddress(c, trustProxy))) ??
      publicJson(core.metadata(tenant))
    );
  });
  app.get('/.well-known/dac/t/:tenant/jwks.json', async (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    if (!tenant) return notFound();
    return (
      (await limitApi(core, tenant, clientAddress(c, trustProxy))) ?? publicJson(core.jwks(tenant))
    );
  });
}
