// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The blocking page (spec 7.2), in the variant of the app or the request.

import type { PageContext } from '@herodes/core';
import { COPY, type CopyVars } from './copy.js';
import { Back, Heading, P, PostButton } from './parts.js';

export function Blocking({ ctx, product }: { ctx: PageContext; product: string }) {
  const vars: CopyVars = { product, operator: ctx.operator, regulation: ctx.regulation };
  const malicious = ctx.variant === 'malicious_compliance';
  const copy = malicious ? COPY.blocking.malicious : COPY.blocking.restricted;
  return (
    <>
      <Heading>{copy.heading}</Heading>
      {copy.body(vars).map((text) => (
        <P key={text}>{text}</P>
      ))}
      {malicious ? (
        <P>
          {COPY.blocking.malicious.absurd}
          {ctx.feedbackUrl ? (
            <>
              {' '}
              <a className="underline underline-offset-4" href={ctx.feedbackUrl} rel="noreferrer">
                {COPY.blocking.malicious.feedback}
              </a>
            </>
          ) : null}
        </P>
      ) : null}
      <PostButton tenant={ctx.tenant} path="continue" label={COPY.blocking.confirm} />
      <p className="text-sm leading-relaxed text-stone-500 dark:text-stone-400">
        {COPY.blocking.footer(vars)}
      </p>
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}
