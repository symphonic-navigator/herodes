// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The hosted deletion page, spec 5.7: GET /t/<tenant>/delete shows the
// address form; POST .../delete/email sends a code; POST .../delete/code
// confirms it, deletes, and answers "Deleted." whether or not a record
// existed. The confirming answer leaves after the lookup floor, so its timing
// does not tell either (DAC 7).

import type { Core, FlowView, Tenant } from '@herodes/core';
import type { Context, Hono } from 'hono';
import { DELETE_COOKIE, readDeleteCookie } from '../cookies.js';
import { holdUntil } from '../floor.js';
import { fieldOf, formBody, formField, notFound } from '../http.js';
import { clientAddress, limitBrowser } from '../limits.js';
import { respond, sameOrigin } from './flow.js';

export function registerDeleteRoutes(app: Hono, core: Core, trustProxy: boolean): void {
  const route =
    (
      fn: (tenant: Tenant, c: Context, cookie: string | null, client: string) => Promise<FlowView>,
    ) =>
    async (c: Context) => {
      const startedAt = performance.now();
      const tenant = core.tenant(c.req.param('tenant') ?? '');
      if (!tenant) return notFound();
      if (c.req.method === 'POST' && !sameOrigin(c, core.config.publicUrl)) return notFound();
      const client = clientAddress(c, trustProxy);
      const limited = await limitBrowser(core, tenant, client);
      if (limited) return limited;
      const view = await fn(tenant, c, readDeleteCookie(c.req.header('cookie')), client);
      return respond(core, view, startedAt, DELETE_COOKIE);
    };

  app.get(
    '/t/:tenant/delete',
    route(async (tenant) => core.deletions.show(tenant)),
  );
  app.post(
    '/t/:tenant/delete/email',
    route(async (tenant, c, cookie, client) => {
      // "Send again" posts `again` and no address: the running deletion's address is used.
      const body = await formBody(c.req.raw);
      const typed = fieldOf(body, 'again') !== null ? null : (fieldOf(body, 'email') ?? '');
      return core.deletions.sendCode(tenant, cookie, typed, client);
    }),
  );
  app.post(
    '/t/:tenant/delete/code',
    route(async (tenant, c, cookie) => {
      const startedAt = performance.now();
      const view = await core.deletions.checkCode(
        tenant,
        cookie,
        await formField(c.req.raw, 'code'),
      );
      if (view.kind === 'page' && view.page === 'deleted') {
        const { lookupFloorMs, lookupJitterMs } = core.config.timing;
        await holdUntil(startedAt, lookupFloorMs, lookupJitterMs);
      }
      return view;
    }),
  );
}
