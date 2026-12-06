// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The browser side of a flow: `start` (DAC 5.2) and the hosted pages under
// /t/<tenant>/f/ (spec 2.4). The core decides; this file reads the cookie and
// form fields, renders the view and sets or clears the cookie.

import type { Core, FlowView, Tenant } from '@herodes/core';
import type { Context, Hono } from 'hono';
import { clearFlowCookie, FLOW_COOKIE, readFlowCookie, setFlowCookie } from '../cookies.js';
import { holdUntil } from '../floor.js';
import { formField, json, notFound } from '../http.js';
import { clientAddress, limitApi, limitBrowser } from '../limits.js';
import { pageHeaders, pageStatus, renderPage } from '../pages/render.js';
import { isPhone } from '../pages/wallet.js';

export async function respond(
  core: Core,
  view: FlowView,
  startedAt: number,
  cookie = FLOW_COOKIE,
  headers: Headers | null = null,
): Promise<Response> {
  if (view.kind === 'redirect') {
    const headers = new Headers({
      location: view.location,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    if (view.clearCookie) headers.append('set-cookie', clearFlowCookie());
    return new Response(null, { status: 303, headers });
  }
  // The busy page leaves after the same floor as the API's busy answer (spec 4.2).
  if (view.page === 'busy') {
    await holdUntil(startedAt, core.config.timing.lookupFloorMs, core.config.timing.lookupJitterMs);
  }
  const out = new Headers(pageHeaders(core.config.publicUrl, view.ctx.returnOrigin));
  if (view.setCookie) out.append('set-cookie', setFlowCookie(view.setCookie, cookie));
  else if (view.clearCookie) out.append('set-cookie', clearFlowCookie(cookie));
  const phone = isPhone({
    userAgent: headers?.get('user-agent'),
    mobileHint: headers?.get('sec-ch-ua-mobile'),
  });
  // The page differs by device only on the wallet page; caches must not mix them up.
  if (view.page === 'wallet') out.set('vary', 'User-Agent, Sec-CH-UA-Mobile');
  return new Response(renderPage(view, { phone }), { status: pageStatus(view.page), headers: out });
}

/**
 * Every flow POST comes from the service's own pages. SameSite=Lax keeps other
 * sites out, but not sibling hosts of the same site (an app on the same
 * domain): they could end a person's flow or confirm their own address in it.
 * Browsers send Sec-Fetch-Site, or at least Origin, on a form POST; a request
 * with neither is not a browser's cross-site POST.
 */
export function sameOrigin(c: Context, publicUrl: string): boolean {
  const site = c.req.header('sec-fetch-site');
  if (site !== undefined) return site === 'same-origin';
  const origin = c.req.header('origin');
  if (origin !== undefined) return origin === new URL(publicUrl).origin;
  return true;
}

export function registerFlowRoutes(app: Hono, core: Core, trustProxy: boolean): void {
  const withTenant =
    (
      fn: (tenant: Tenant, c: Context, cookie: string | null, client: string) => Promise<FlowView>,
      kinds: Array<'client' | 'start'> = ['client'],
    ) =>
    async (c: Context) => {
      const startedAt = performance.now();
      const tenant = core.tenant(c.req.param('tenant') ?? '');
      if (!tenant) return notFound();
      if (c.req.method === 'POST' && !sameOrigin(c, core.config.publicUrl)) return notFound();
      const client = clientAddress(c, trustProxy);
      const limited = await limitBrowser(core, tenant, client, kinds);
      if (limited) return limited;
      const view = await fn(tenant, c, readFlowCookie(c.req.header('cookie')), client);
      return respond(core, view, startedAt, FLOW_COOKIE, c.req.raw.headers);
    };

  app.get(
    '/t/:tenant/dac/v1/start',
    withTenant(
      (tenant, c) => core.flows.start(tenant, c.req.query('request_uri') ?? ''),
      ['client', 'start'],
    ),
  );
  app.get(
    '/t/:tenant/f',
    withTenant((tenant, _c, cookie) => core.flows.show(tenant, cookie)),
  );
  app.get(
    '/t/:tenant/f/return',
    withTenant((tenant, _c, cookie) => core.flows.show(tenant, cookie)),
  );
  app.post(
    '/t/:tenant/f/continue',
    withTenant((tenant, _c, cookie) => core.flows.proceed(tenant, cookie)),
  );
  app.post(
    '/t/:tenant/f/method',
    withTenant(async (tenant, c, cookie, client) =>
      core.flows.choose(tenant, cookie, (await formField(c.req.raw, 'method')) ?? '', client),
    ),
  );
  app.post(
    '/t/:tenant/f/methods',
    withTenant((tenant, _c, cookie) => core.flows.methods(tenant, cookie)),
  );
  app.post(
    '/t/:tenant/f/email',
    withTenant(async (tenant, c, cookie, client) =>
      core.flows.sendCode(tenant, cookie, await formField(c.req.raw, 'email'), client),
    ),
  );
  app.post(
    '/t/:tenant/f/code',
    withTenant(async (tenant, c, cookie) =>
      core.flows.checkCode(tenant, cookie, await formField(c.req.raw, 'code')),
    ),
  );
  app.post(
    '/t/:tenant/f/address',
    withTenant((tenant, _c, cookie) => core.flows.changeAddress(tenant, cookie)),
  );
  // For the waiting page's script: `{"done":true}` once the flow page shows something new.
  // It counts against the API limit: the waiting page polls it every two seconds.
  app.get('/t/:tenant/f/status', async (c) => {
    const tenant = core.tenant(c.req.param('tenant') ?? '');
    if (!tenant) return notFound();
    const limited = await limitApi(core, tenant, clientAddress(c, trustProxy));
    if (limited) return limited;
    return json(await core.flows.status(tenant, readFlowCookie(c.req.header('cookie'))), 200);
  });
  app.post(
    '/t/:tenant/f/back',
    withTenant((tenant, _c, cookie) => core.flows.back(tenant, cookie)),
  );
}
