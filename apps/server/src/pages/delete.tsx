// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The hosted deletion page (spec 5.7): address, code, "Deleted.". Outside any
// flow, so it names no product and has no "Back to {product}".

import type { EmailNotice, PageContext } from '@herodes/core';
import { COPY } from './copy.js';
import { buttonClass, Heading, Notice, P } from './parts.js';

const INPUT =
  'w-full rounded-lg border border-stone-300 bg-white px-4 py-3 text-lg text-stone-900 focus:border-stone-900 focus:outline-2 focus:outline-stone-900 dark:border-stone-600 dark:bg-stone-950 dark:text-stone-100';

export function deleteAction(tenant: string, path: 'email' | 'code'): string {
  return `/t/${tenant}/delete/${path}`;
}

export function DeleteEmailPage(props: { ctx: PageContext; notice?: EmailNotice }) {
  const { ctx, notice } = props;
  return (
    <>
      <Heading>{COPY.delete.heading}</Heading>
      <P>{COPY.delete.intro}</P>
      {notice ? <Notice>{COPY.notices[notice]}</Notice> : null}
      <form
        method="post"
        action={deleteAction(ctx.tenant, 'email')}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-col gap-2">
          <label htmlFor="email" className="font-medium">
            {COPY.email.label}
          </label>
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
        </div>
        <button type="submit" className={buttonClass('primary')}>
          {COPY.delete.send}
        </button>
      </form>
    </>
  );
}

export function DeleteCodePage(props: { ctx: PageContext; email: string; notice?: EmailNotice }) {
  const { ctx, email, notice } = props;
  return (
    <>
      <Heading>{COPY.code.heading}</Heading>
      <P>{COPY.code.sent(email)}</P>
      {notice ? <Notice>{COPY.notices[notice]}</Notice> : null}
      <form method="post" action={deleteAction(ctx.tenant, 'code')} className="flex flex-col gap-4">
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
          {COPY.delete.confirm}
        </button>
      </form>
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
        <span className="text-stone-500 dark:text-stone-400">{COPY.code.notReceived}</span>
        <form method="post" action={deleteAction(ctx.tenant, 'email')}>
          <input type="hidden" name="again" value="1" />
          <button type="submit" className={buttonClass('link')}>
            {COPY.code.resend}
          </button>
        </form>
      </div>
    </>
  );
}

export function Deleted() {
  return <Heading>{COPY.delete.done}</Heading>;
}
