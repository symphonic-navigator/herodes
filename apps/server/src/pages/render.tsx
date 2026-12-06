// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Renders a flow view to HTML with React on the server (no hydration, no
// client framework) and supplies the response headers of spec 7.1.

import type { FlowView, PageName } from '@herodes/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { Blocking } from './blocking.js';
import { COPY } from './copy.js';
import { DeleteCodePage, Deleted, DeleteEmailPage } from './delete.js';
import { CodePage, EmailPage } from './email.js';
import {
  Busy,
  Failed,
  Handover,
  InvalidLink,
  NoMethod,
  NotConfirmed,
  SlowDown,
  Timeout,
  Waiting,
} from './ends.js';
import { Layout } from './layout.js';
import { Methods } from './methods.js';
import { action } from './parts.js';
import { Wallet } from './wallet.js';

export type PageView = Extract<FlowView, { kind: 'page' }>;

/**
 * Spec 7.1. `form-action` also names the origin of the flow's return URI on
 * pages of a running flow: browsers check a form submission's redirects
 * against `form-action`, and "Back to {product}" (like every exit after a
 * button) answers with a 303 to the return URI.
 */
export function csp(returnOrigin: string | null = null): string {
  const formAction = returnOrigin ? `'self' ${returnOrigin}` : `'self'`;
  return `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`;
}

/** The policy of a page outside a running flow. */
export const CSP = csp();

const TITLES: Record<PageName, string> = {
  handover: COPY.handover.title,
  wallet: COPY.wallet.title,
  blocking: COPY.blocking.malicious.title,
  email: COPY.email.title,
  code: COPY.code.title,
  methods: COPY.methods.title,
  not_confirmed: COPY.notConfirmed.title,
  no_method: COPY.noMethod.title,
  busy: COPY.busy.title,
  waiting: COPY.waiting.title,
  failed: COPY.failed.title,
  timeout: COPY.timeout.title,
  invalid_link: COPY.invalidLink.title,
  slow_down: COPY.slowDown.title,
  delete_email: COPY.delete.title,
  delete_code: COPY.code.title,
  deleted: COPY.delete.doneTitle,
};

function Body({ view, phone }: { view: PageView; phone: boolean }) {
  const { ctx } = view;
  const product = ctx.product ?? COPY.someProduct;
  switch (view.page) {
    case 'handover':
      return (
        <Handover
          ctx={ctx}
          product={product}
          url={view.handoverUrl ?? ''}
          {...(view.method ? { method: view.method } : {})}
        />
      );
    case 'wallet':
      return view.wallet ? (
        <Wallet
          ctx={ctx}
          product={product}
          wallet={view.wallet}
          phone={phone}
          {...(view.method ? { method: view.method } : {})}
        />
      ) : null;
    case 'blocking':
      return <Blocking ctx={ctx} product={product} />;
    case 'email':
      return (
        <EmailPage
          ctx={ctx}
          product={product}
          fixed={view.fixedEmail === true}
          {...(view.email !== undefined ? { email: view.email } : {})}
          {...(view.notice ? { notice: view.notice } : {})}
        />
      );
    case 'code':
      return (
        <CodePage
          ctx={ctx}
          product={product}
          email={view.email ?? ''}
          fixed={view.fixedEmail === true}
          {...(view.notice ? { notice: view.notice } : {})}
        />
      );
    case 'methods':
      return (
        <Methods
          ctx={ctx}
          product={product}
          methods={view.methods ?? []}
          fallback={view.fallback ?? []}
        />
      );
    case 'waiting':
      return (
        <Waiting ctx={ctx} product={product} {...(view.method ? { method: view.method } : {})} />
      );
    case 'not_confirmed':
      return <NotConfirmed ctx={ctx} product={product} />;
    case 'no_method':
      return <NoMethod ctx={ctx} product={product} />;
    case 'busy':
      return <Busy ctx={ctx} product={product} />;
    case 'failed':
      return (
        <Failed ctx={ctx} product={product} {...(view.method ? { method: view.method } : {})} />
      );
    case 'timeout':
      return <Timeout ctx={ctx} product={product} />;
    case 'invalid_link':
      return <InvalidLink ctx={ctx} />;
    case 'slow_down':
      return <SlowDown />;
    case 'delete_email':
      return <DeleteEmailPage ctx={ctx} {...(view.notice ? { notice: view.notice } : {})} />;
    case 'delete_code':
      return (
        <DeleteCodePage
          ctx={ctx}
          email={view.email ?? ''}
          {...(view.notice ? { notice: view.notice } : {})}
        />
      );
    case 'deleted':
      return <Deleted />;
  }
}

/** How the request looks: only used to put the wallet page's link or QR code first. */
export interface RenderOptions {
  phone?: boolean;
}

export function renderPage(view: PageView, opts: RenderOptions = {}): string {
  const polls = view.page === 'waiting' || view.page === 'wallet';
  const waiting = polls
    ? { statusUrl: action(view.ctx.tenant, 'status'), pageUrl: `/t/${view.ctx.tenant}/f` }
    : undefined;
  // The wallet page refreshes slowly without JavaScript: a reload folds the QR code away again.
  const refresh = waiting
    ? { seconds: view.page === 'wallet' ? 20 : 5, url: waiting.pageUrl }
    : view.page === 'handover' && view.handoverUrl
      ? { seconds: 0, url: view.handoverUrl }
      : undefined;
  return `<!doctype html>\n${renderToStaticMarkup(
    <Layout
      title={TITLES[view.page]}
      footer={{ ctx: view.ctx, deletion: view.page.startsWith('delete') }}
      {...(waiting ? { waiting } : {})}
      {...(refresh ? { refresh } : {})}
    >
      <Body view={view} phone={opts.phone === true} />
    </Layout>,
  )}\n`;
}

/** Response headers of every hosted page (spec 7.1). */
export function pageHeaders(
  publicUrl: string,
  returnOrigin: string | null = null,
): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': csp(returnOrigin),
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    ...(publicUrl.startsWith('https://')
      ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' }
      : {}),
  };
}

/** HTTP status of each page. */
export function pageStatus(page: PageName): number {
  if (page === 'invalid_link') return 400;
  if (page === 'busy') return 503;
  if (page === 'slow_down') return 429;
  return 200;
}
