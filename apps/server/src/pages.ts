// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hosted pages of a running flow, server-rendered from the copy in
// docs/copy.md. Milestone 5 renders plain HTML without styles; milestone 6
// replaces this with the React pages and their stylesheet. The rules of spec
// 7.1 already hold: the CSP, no third-party anything, no product name of this
// service anywhere, and "Back to {product}" on every page of a running flow.

import type { FlowView, MethodChoice, PageContext, PageName } from '@herodes/core';

/** Spec 7.1, exactly. */
export const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c] as string);
}

function action(ctx: PageContext, path: string): string {
  return escapeHtml(`/t/${ctx.tenant}/f/${path}`);
}

function button(ctx: PageContext, path: string, label: string, field?: [string, string]): string {
  const hidden = field
    ? `<input type="hidden" name="${escapeHtml(field[0])}" value="${escapeHtml(field[1])}">`
    : '';
  return `<form method="post" action="${action(ctx, path)}">${hidden}<button type="submit">${escapeHtml(label)}</button></form>`;
}

function product(ctx: PageContext): string {
  return ctx.product ?? 'the app';
}

function back(ctx: PageContext): string {
  return button(ctx, 'back', `Back to ${product(ctx)}`);
}

function contact(ctx: PageContext): string {
  const c = ctx.complaintContact;
  const href = c.startsWith('https://') ? c : `mailto:${c}`;
  return `<a href="${escapeHtml(href)}">${escapeHtml(c)}</a>`;
}

function p(text: string): string {
  return `<p>${escapeHtml(text)}</p>`;
}

function blocking(ctx: PageContext): string {
  const name = product(ctx);
  const body =
    ctx.variant === 'malicious_compliance'
      ? [
          '<h1>Adults only. Not because of what&#39;s here.</h1>',
          p(`There is nothing in ${name} that could harm anyone under 18.`),
          p(
            `But under ${ctx.regulation}, offering a service to minors brings duties that a small provider cannot carry: risk assessments, age-appropriate design, separate defaults and safeguards for every age group. We would gladly offer ${name} to everyone. We cannot afford to.`,
          ),
          p(`So ${name} is for adults only, and we ask you to confirm your age once.`),
          ctx.feedbackUrl
            ? `<p>If you think that is absurd, so do we. <a href="${escapeHtml(ctx.feedbackUrl)}">Tell the people who made the rule.</a></p>`
            : p('If you think that is absurd, so do we.'),
        ]
      : [
          '<h1>Adults only.</h1>',
          p(
            `${name} contains content or features that are restricted to adults. Under ${ctx.regulation}, we have to confirm your age before you continue.`,
          ),
          p(
            'We do not offer a separate version for younger users. Building and running one safely is more than a small provider can do.',
          ),
        ];
  return [
    ...body,
    button(ctx, 'continue', 'Confirm my age'),
    p(
      `How this works: you go to ${ctx.operator}'s age check once. It tells ${name} only "confirmed" or "not confirmed". It does not keep your date of birth, documents or photos.`,
    ),
    back(ctx),
  ].join('\n');
}

function methodList(ctx: PageContext, methods: MethodChoice[]): string {
  return `<ul>${methods
    .map(
      (m) =>
        `<li>${button(ctx, 'method', m.label, ['method', m.id])}<span>${escapeHtml(m.hint)}</span></li>`,
    )
    .join('')}</ul>`;
}

function methods(ctx: PageContext, main: MethodChoice[], fallback: MethodChoice[]): string {
  return [
    '<h1>How would you like to confirm your age?</h1>',
    p('Pick one. Each shows us only whether you are 18 or older.'),
    methodList(ctx, main),
    ...(fallback.length > 0
      ? [
          '<h2>Other ways to confirm your age</h2>',
          p('No EU age verification app or wallet?'),
          methodList(ctx, fallback),
        ]
      : []),
    back(ctx),
  ].join('\n');
}

const TITLES: Record<PageName, string> = {
  blocking: 'Adults only',
  identifier: 'That didn’t work',
  methods: 'Confirm your age',
  not_confirmed: 'Not confirmed',
  no_method: 'Try again tomorrow',
  busy: 'Too many people at once',
  waiting: 'Waiting',
  failed: 'That didn’t work',
  timeout: 'This took too long',
  invalid_link: 'This link has expired',
};

function body(view: Extract<FlowView, { kind: 'page' }>): string {
  const { ctx } = view;
  switch (view.page) {
    case 'blocking':
      return blocking(ctx);
    case 'methods':
      return methods(ctx, view.methods ?? [], view.fallback ?? []);
    case 'not_confirmed':
      return [
        '<h1>We couldn&#39;t confirm that you are 18 or older.</h1>',
        p('You can try again in 24 hours.'),
        `<p>If you think this is wrong, contact ${escapeHtml(ctx.operator)}: ${contact(ctx)}.</p>`,
        back(ctx),
      ].join('\n');
    case 'no_method':
      return [
        '<h1>We can&#39;t check your age right now.</h1>',
        `<p>Please try again tomorrow. If this keeps happening, contact ${escapeHtml(ctx.operator)}: ${contact(ctx)}.</p>`,
        back(ctx),
      ].join('\n');
    case 'busy':
      return [
        '<h1>Too many people at once.</h1>',
        p('Please try again in a minute.'),
        back(ctx),
      ].join('\n');
    case 'waiting':
      return [
        `<h1>Waiting for ${escapeHtml(view.method?.label ?? 'the age check')}…</h1>`,
        p(`You can close this tab once you're done there; we'll take you back to ${product(ctx)}.`),
        back(ctx),
      ].join('\n');
    case 'failed':
      return [
        '<h1>That didn&#39;t work.</h1>',
        p('Nothing was saved.'),
        ...(view.method ? [button(ctx, 'method', 'Try again', ['method', view.method.id])] : []),
        button(ctx, 'methods', 'Choose another method'),
        back(ctx),
      ].join('\n');
    case 'identifier':
      // Email confirmation arrives with milestone 6; until then only vouched subjects can continue.
      return ['<h1>That didn&#39;t work.</h1>', p('Nothing was saved.'), back(ctx)].join('\n');
    case 'timeout':
      return ['<h1>This took too long.</h1>', p('Nothing was saved.'), back(ctx)].join('\n');
    case 'invalid_link':
      return [
        '<h1>This link has expired.</h1>',
        p(
          ctx.product
            ? `Go back to ${ctx.product} and start again.`
            : 'Go back to where you came from and start again.',
        ),
      ].join('\n');
  }
}

/** Response headers of every hosted page (spec 7.1). */
export function pageHeaders(publicUrl: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': CSP,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    ...(publicUrl.startsWith('https://')
      ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' }
      : {}),
  };
}

export function renderPage(view: Extract<FlowView, { kind: 'page' }>): string {
  const refresh = view.page === 'waiting' ? '<meta http-equiv="refresh" content="3">' : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${refresh}<title>${escapeHtml(TITLES[view.page])}</title>
</head>
<body>
<main>
${body(view)}
</main>
</body>
</html>
`;
}

/** HTTP status of each page. */
export function pageStatus(page: PageName): number {
  if (page === 'invalid_link') return 400;
  if (page === 'busy') return 503;
  return 200;
}
