// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Rate limits at the HTTP edge (spec 5.1, DAC 8). The client address is the
// socket's, or behind a reverse proxy (`HERODES_TRUST_PROXY=true`) the
// right-most `X-Forwarded-For` entry, which is the one the proxy added. It is
// used only as a counter key, and the core HMACs it before Redis sees it.

import { type Core, pageContext, SlowDown, type Tenant } from '@herodes/core';
import type { Context } from 'hono';
import { json } from './http.js';
import { pageHeaders, renderPage } from './pages/render.js';

/** The address a request comes from, for counting only. Never logged, never stored as is. */
export function clientAddress(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const last = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
    if (last) return last;
  }
  const server = c.env as { requestIP?: (req: Request) => { address: string } | null } | undefined;
  try {
    return server?.requestIP?.(c.req.raw)?.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** The static page a browser gets over its limit (DAC 8): 429, no detail. */
export function slowDownPage(core: Core, tenant: Tenant): Response {
  const view = {
    kind: 'page' as const,
    page: 'slow_down' as const,
    ctx: pageContext(tenant, null, 'restricted'),
  };
  return new Response(renderPage(view), {
    status: 429,
    headers: { ...pageHeaders(core.config.publicUrl), 'retry-after': '60' },
  });
}

/** `429 {"error":"slow_down"}` for the server-to-server API (DAC 5.1, 8). */
export function slowDown(): Response {
  return json({ error: 'slow_down' }, 429);
}

/**
 * Counts a browser request against the client's limits; the slow-down page
 * when any is exceeded, null otherwise.
 */
export async function limitBrowser(
  core: Core,
  tenant: Tenant,
  client: string,
  kinds: Array<'client' | 'start'> = ['client'],
): Promise<Response | null> {
  try {
    for (const kind of kinds) await core.limit(tenant, kind, client);
    return null;
  } catch (e) {
    if (e instanceof SlowDown) return slowDownPage(core, tenant);
    throw e;
  }
}

/** Counts a server-to-server request against the client's API limit; 429 JSON when exceeded. */
export async function limitApi(
  core: Core,
  tenant: Tenant,
  client: string,
): Promise<Response | null> {
  try {
    await core.limit(tenant, 'client_api', client);
    return null;
  } catch (e) {
    if (e instanceof SlowDown) return slowDown();
    throw e;
  }
}
