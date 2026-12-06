// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Email confirmation (spec 3.1 step 3, 5.2): the address, then the code.
// With `confirm_email` the address is the app's and is shown read-only; the
// server ignores anything posted in its place.

import type { EmailNotice, PageContext } from '@herodes/core';
import { COPY } from './copy.js';
import { action, Back, buttonClass, Heading, Notice, P, PostButton } from './parts.js';

const INPUT =
  'w-full rounded-lg border border-stone-300 bg-white px-4 py-3 text-lg text-stone-900 focus:border-stone-900 focus:outline-2 focus:outline-stone-900 read-only:bg-stone-100 read-only:text-stone-600 dark:border-stone-600 dark:bg-stone-950 dark:text-stone-100 dark:read-only:bg-stone-800 dark:read-only:text-stone-300';

export function EmailPage(props: {
  ctx: PageContext;
  product: string;
  email?: string;
  fixed: boolean;
  notice?: EmailNotice;
}) {
  const { ctx, product, email, fixed, notice } = props;
  return (
    <>
      <Heading>{COPY.email.heading(product)}</Heading>
      <P>{COPY.email.intro}</P>
      {notice ? <Notice>{COPY.notices[notice]}</Notice> : null}
      <form method="post" action={action(ctx.tenant, 'email')} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label htmlFor="email" className="font-medium">
            {COPY.email.label}
          </label>
          {fixed ? (
            <input id="email" className={INPUT} type="email" value={email ?? ''} readOnly />
          ) : (
            <input
              id="email"
              className={INPUT}
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              maxLength={300}
              required
            />
          )}
        </div>
        <button type="submit" className={buttonClass('primary')}>
          {COPY.email.send}
        </button>
      </form>
      <p className="text-sm leading-relaxed text-stone-500 dark:text-stone-400">{COPY.email.why}</p>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

export function CodePage(props: {
  ctx: PageContext;
  product: string;
  email: string;
  fixed: boolean;
  notice?: EmailNotice;
}) {
  const { ctx, product, email, fixed, notice } = props;
  return (
    <>
      <Heading>{COPY.code.heading}</Heading>
      <P>{COPY.code.sent(email)}</P>
      {notice ? <Notice>{COPY.notices[notice]}</Notice> : null}
      <form method="post" action={action(ctx.tenant, 'code')} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label htmlFor="code" className="font-medium">
            {COPY.code.label}
          </label>
          <input
            id="code"
            className={`${INPUT} font-mono tracking-[0.3em]`}
            type="text"
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9 \-]*"
            maxLength={12}
            required
          />
        </div>
        <button type="submit" className={buttonClass('primary')}>
          {COPY.code.confirm}
        </button>
      </form>
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
        <span className="text-stone-500 dark:text-stone-400">{COPY.code.notReceived}</span>
        <PostButton tenant={ctx.tenant} path="email" label={COPY.code.resend} kind="link" />
        {fixed ? null : (
          <PostButton
            tenant={ctx.tenant}
            path="address"
            label={COPY.code.otherAddress}
            kind="link"
          />
        )}
      </div>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}
