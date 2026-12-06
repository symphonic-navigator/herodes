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

/**
 * The counter key for an address: IPv4 as is (IPv4-mapped IPv6 too), IPv6 by
 * its /64, because one host usually holds a whole /64 and could otherwise
 * step around every per-client limit. Anything unparsable counts as itself.
 */
export function addressKey(address: string): string {
  const a =
    address
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .split('%')[0] ?? '';
  const mapped = /^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1] as string;
  if (!a.includes(':')) return a;
  const [head = '', tail] = a.split('::');
  if (a.split('::').length > 2) return a;
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  // A trailing embedded IPv4 takes two groups; it never reaches the first four.
  const rightGroups = right.reduce((n, g) => n + (g.includes('.') ? 2 : 1), 0);
  const missing = tail === undefined ? 0 : 8 - left.length - rightGroups;
  if (missing < 0) return a;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (!groups.slice(0, 4).every((g) => /^[0-9a-f]{1,4}$/.test(g))) return a;
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}

/** The address a request comes from, for counting only. Never logged, never stored as is. */
export function clientAddress(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const last = c.req.header('x-forwarded-for')?.split(',').pop()?.trim();
    if (last) return addressKey(last);
  }
  const server = c.env as { requestIP?: (req: Request) => { address: string } | null } | undefined;
  try {
    return addressKey(server?.requestIP?.(c.req.raw)?.address ?? 'unknown');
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
