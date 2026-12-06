// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The document around every hosted page: one stylesheet and at most one
// script, both first-party under /assets/ (spec 7.1: no inline script or
// style, nothing from a third party). The waiting page also refreshes itself
// without JavaScript.

import type { PageContext } from '@herodes/core';
import type { ReactNode } from 'react';
import { ASSETS } from '../assets.js';
import { COPY } from './copy.js';

/**
 * The footer links of every page (docs/copy.md, "Footer links"): the privacy
 * notice, the imprint when set, and the deletion page unless this is it.
 * New tabs, so a running check is not lost.
 */
function FooterLinks(props: { ctx: PageContext; deletion: boolean }) {
  const { ctx, deletion } = props;
  const links: Array<{ href: string; text: string }> = [
    { href: ctx.privacyUrl, text: COPY.footerLinks.privacy },
    ...(ctx.imprintUrl ? [{ href: ctx.imprintUrl, text: COPY.footerLinks.imprint }] : []),
    ...(deletion ? [] : [{ href: `/t/${ctx.tenant}/delete`, text: COPY.footerLinks.delete }]),
  ];
  return (
    <footer className="flex flex-wrap justify-center gap-x-2 text-sm text-stone-500 dark:text-stone-400">
      {links.map((l, i) => (
        <span key={l.href}>
          {i > 0 ? <span aria-hidden="true">· </span> : null}
          <a href={l.href} target="_blank" rel="noopener noreferrer" className="underline">
            {l.text}
          </a>
        </span>
      ))}
    </footer>
  );
}

export function Layout(props: {
  title: string;
  children: ReactNode;
  /** The footer links; left out only where no tenant is known. */
  footer?: { ctx: PageContext; deletion: boolean };
  /** The waiting page: reload every few seconds, and let the script poll sooner. */
  waiting?: { statusUrl: string; pageUrl: string };
  /** Move on to this URL after this many seconds, without JavaScript. */
  refresh?: { seconds: number; url: string };
}) {
  const { title, children, waiting, refresh, footer } = props;
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        {refresh ? (
          <meta httpEquiv="refresh" content={`${refresh.seconds};url=${refresh.url}`} />
        ) : null}
        <title>{title}</title>
        <link rel="stylesheet" href={ASSETS.stylesheet.path} />
        {waiting ? <script src={ASSETS.script.path} defer /> : null}
      </head>
      <body className="min-h-screen bg-stone-100 font-sans text-stone-900 antialiased dark:bg-stone-950 dark:text-stone-100">
        <main
          className="mx-auto flex max-w-lg flex-col gap-5 px-5 py-10 sm:py-16"
          {...(waiting ? { 'data-status': waiting.statusUrl, 'data-page': waiting.pageUrl } : {})}
        >
          <div className="flex flex-col gap-5 rounded-2xl bg-white p-6 shadow-sm ring-1 ring-stone-200 sm:p-8 dark:bg-stone-900 dark:ring-stone-800">
            {children}
          </div>
          {footer ? <FooterLinks ctx={footer.ctx} deletion={footer.deletion} /> : null}
        </main>
      </body>
    </html>
  );
}
