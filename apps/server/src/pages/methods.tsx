// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Method choice (spec 3.1 step 6). A single method is still a choice: the
// person sees what is about to happen. Fallback methods sit under their own
// heading.

import type { MethodChoice, PageContext } from '@herodes/core';
import { COPY } from './copy.js';
import { action, Back, Heading, P } from './parts.js';

function MethodList({ tenant, methods }: { tenant: string; methods: MethodChoice[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {methods.map((m) => (
        <li key={m.id}>
          <form method="post" action={action(tenant, 'method')}>
            <input type="hidden" name="method" value={m.id} />
            <button
              type="submit"
              className="flex w-full cursor-pointer flex-col items-start gap-1 rounded-lg border border-stone-300 bg-white px-5 py-4 text-left hover:border-stone-900 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 dark:border-stone-600 dark:bg-stone-900 dark:hover:border-stone-300 dark:hover:bg-stone-800"
            >
              <span className="font-medium">{m.label}</span>
              {m.hint ? (
                <span className="text-sm text-stone-500 dark:text-stone-400">{m.hint}</span>
              ) : null}
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}

export function Methods(props: {
  ctx: PageContext;
  product: string;
  methods: MethodChoice[];
  fallback: MethodChoice[];
}) {
  const { ctx, product, methods, fallback } = props;
  return (
    <>
      <Heading>{COPY.methods.heading}</Heading>
      <P>{COPY.methods.intro}</P>
      <MethodList tenant={ctx.tenant} methods={methods} />
      {fallback.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">{COPY.methods.otherHeading}</h2>
          <P>{COPY.methods.otherIntro}</P>
          <MethodList tenant={ctx.tenant} methods={fallback} />
        </section>
      ) : null}
      <Back tenant={ctx.tenant} product={product} />
    </>
  );
}
