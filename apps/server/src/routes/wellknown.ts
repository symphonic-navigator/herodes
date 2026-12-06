// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tenant metadata and keys (DAC 4.2), following the RFC 8414 insertion rule.

import type { Core } from '@herodes/core';
import type { Hono } from 'hono';
import { notFound } from '../http.js';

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

export function registerWellKnownRoutes(app: Hono, core: Core): void {
  app.get('/.well-known/dac/t/:tenant', (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    return tenant ? publicJson(core.metadata(tenant)) : notFound();
  });
  app.get('/.well-known/dac/t/:tenant/jwks.json', (c) => {
    const tenant = core.tenant(c.req.param('tenant'));
    return tenant ? publicJson(core.jwks(tenant)) : notFound();
  });
}
