// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Building blocks shared by the hosted pages. Every action is a form POST to
// the tenant's flow path; nothing readable goes into a URL (M3).

import type { ReactNode } from 'react';
import { COPY } from './copy.js';

export interface FlowPaths {
  tenant: string;
}

export function action(tenant: string, path: string): string {
  return `/t/${tenant}/f/${path}`;
}

export function Heading({ children }: { children: ReactNode }) {
  return <h1 className="text-2xl font-semibold tracking-tight text-balance">{children}</h1>;
}

export function P({ children }: { children: ReactNode }) {
  return <p className="leading-relaxed text-stone-700 dark:text-stone-300">{children}</p>;
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
    >
      {children}
    </p>
  );
}

const PRIMARY =
  'w-full cursor-pointer rounded-lg bg-stone-900 px-5 py-3 font-medium text-white hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-stone-300 dark:focus-visible:outline-stone-100';
const SECONDARY =
  'w-full cursor-pointer rounded-lg border border-stone-300 bg-white px-5 py-3 font-medium text-stone-900 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 dark:border-stone-600 dark:bg-stone-900 dark:text-stone-100 dark:hover:bg-stone-800';
const LINK =
  'cursor-pointer text-stone-600 underline underline-offset-4 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-100';

export type ButtonKind = 'primary' | 'secondary' | 'link';

export function buttonClass(kind: ButtonKind): string {
  return kind === 'primary' ? PRIMARY : kind === 'secondary' ? SECONDARY : LINK;
}

/** A one-button form. */
export function PostButton(props: {
  tenant: string;
  path: string;
  label: string;
  kind?: ButtonKind;
  field?: [string, string];
}) {
  const { tenant, path, label, kind = 'primary', field } = props;
  return (
    <form method="post" action={action(tenant, path)}>
      {field ? <input type="hidden" name={field[0]} value={field[1]} /> : null}
      <button type="submit" className={buttonClass(kind)}>
        {label}
      </button>
    </form>
  );
}

/** "Back to {product}": ends the flow `not_confirmed` (spec 7.1, M1). */
export function Back({ tenant, product }: { tenant: string; product: string }) {
  return (
    <div className="border-t border-stone-200 pt-5 text-center dark:border-stone-700">
      <PostButton tenant={tenant} path="back" label={COPY.back(product)} kind="link" />
    </div>
  );
}

/** The tenant's complaint contact: an https URL or a mail address (spec 7.3). */
export function Contact({ value }: { value: string }) {
  const href = value.startsWith('https://') ? value : `mailto:${value}`;
  return (
    <a className={LINK} href={href} rel="noreferrer">
      {value}
    </a>
  );
}
