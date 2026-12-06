// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pages that end or pause a flow: waiting, not confirmed (with the
// complaint path, spec 7.3), no method, busy, failed, timed out, and the
// expired link.

import type { MethodChoice, PageContext } from '@herodes/core';
import { COPY } from './copy.js';
import { Back, buttonClass, Contact, Heading, P, PostButton } from './parts.js';

export function Waiting(props: { ctx: PageContext; product: string; method?: MethodChoice }) {
  const { ctx, product, method } = props;
  return (
    <>
      <Heading>{COPY.waiting.heading(method?.label ?? product)}</Heading>
      <div className="h-1 w-full overflow-hidden rounded bg-stone-200 dark:bg-stone-800">
        <div className="h-full w-1/3 animate-pulse rounded bg-stone-500" />
      </div>
      <P>{COPY.waiting.body(product)}</P>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

/** A hand-over to another origin (spec 7.1): the page moves on by itself. */
export function Handover(props: {
  ctx: PageContext;
  product: string;
  method?: MethodChoice;
  url: string;
}) {
  const { ctx, product, method, url } = props;
  const provider = method?.label ?? product;
  return (
    <>
      <Heading>{COPY.handover.heading(provider)}</Heading>
      <a className={`${buttonClass('primary')} text-center`} href={url} rel="noreferrer">
        {COPY.handover.link(provider)}
      </a>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

export function NotConfirmed({ ctx, product }: { ctx: PageContext; product: string }) {
  return (
    <>
      <Heading>{COPY.notConfirmed.heading}</Heading>
      <P>{COPY.notConfirmed.retry}</P>
      <P>
        {COPY.notConfirmed.contact(ctx.operator)}
        <Contact value={ctx.complaintContact} />.
      </P>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

export function NoMethod({ ctx, product }: { ctx: PageContext; product: string }) {
  return (
    <>
      <Heading>{COPY.noMethod.heading}</Heading>
      <P>
        {COPY.noMethod.body(ctx.operator)}
        <Contact value={ctx.complaintContact} />.
      </P>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

export function Busy({ ctx, product }: { ctx: PageContext; product: string }) {
  return (
    <>
      <Heading>{COPY.busy.heading}</Heading>
      <P>{COPY.busy.body}</P>
      {/* The deletion page has no app to go back to. */}
      {ctx.product ? <Back tenant={ctx.tenant} product={product} /> : null}
    </>
  );
}

export function Failed(props: { ctx: PageContext; product: string; method?: MethodChoice }) {
  const { ctx, product, method } = props;
  return (
    <>
      <Heading>{COPY.failed.heading}</Heading>
      <P>{COPY.failed.body}</P>
      <div className="flex flex-col gap-3">
        {method ? (
          <PostButton
            tenant={ctx.tenant}
            path="method"
            label={COPY.failed.retry}
            field={['method', method.id]}
          />
        ) : null}
        <PostButton
          tenant={ctx.tenant}
          path="methods"
          label={COPY.failed.another}
          kind={method ? 'secondary' : 'primary'}
        />
      </div>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

export function Timeout({ ctx, product }: { ctx: PageContext; product: string }) {
  return (
    <>
      <Heading>{COPY.timeout.heading}</Heading>
      <P>{COPY.timeout.body}</P>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}

/** No flow: nothing to end, so no "Back" (we do not know where back is). */
export function InvalidLink({ ctx }: { ctx: PageContext }) {
  return (
    <>
      <Heading>{COPY.invalidLink.heading}</Heading>
      <P>{COPY.invalidLink.body(ctx.product)}</P>
    </>
  );
}

/** Over a rate limit (spec 5.1, DAC 8): static, no link, no detail. */
export function SlowDown() {
  return (
    <>
      <Heading>{COPY.slowDown.heading}</Heading>
      <P>{COPY.slowDown.body}</P>
    </>
  );
}
