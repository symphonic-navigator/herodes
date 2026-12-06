// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Email confirmation by code (spec 3.1 step 3, 5.2, S1): six digits, uniform
// random, valid 10 minutes, at most 5 attempts per code, compared in constant
// time; a new code replaces the old one. The mail is plain text with the
// product name and the code: no links, no tracking, and not the name of this
// service. The code lives in the sealed flow state; the attempt counter lives
// in Redis apart from it, so parallel guesses cannot outrun the limit.

import { timingSafeEqual } from 'node:crypto';
import { normaliseSubject } from '@herodes/dac-client';

export const EMAIL_CODE_SECONDS = 10 * 60;
export const EMAIL_CODE_ATTEMPTS = 5;
/** Codes one flow (or one deletion) may send. The per-address limit across them is spec 5.1 (`codeAllowed`). */
export const EMAIL_SENDS_PER_FLOW = 3;

/** Sends one plain-text mail. Implementations never log the address or the text. */
export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

/**
 * Characters that never appear in an address we accept: whitespace and
 * control characters, and everything a mail library could read as a second
 * recipient, a display name or a group (`,` `;` `<` `>` `(` `)` `"` `'` `\` `[` `]` `:`).
 */
const ATOM = String.raw`[^\s\x00-\x1f\x7f@,;<>()"'\\\[\]:]+`;
const ADDRESS = new RegExp(`^${ATOM}@${ATOM}\\.${ATOM}$`);

/**
 * The `email:` subject for an address a person typed or an app named in
 * `confirm_email`, or null when it is not a plain `local@domain.tld` address
 * or the subject would exceed DAC 3's limits.
 */
export function emailSubject(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const trimmed = address.trim();
  if (!ADDRESS.test(trimmed)) return null;
  try {
    return normaliseSubject(`email:${trimmed}`);
  } catch {
    return null;
  }
}

/** The address inside an `email:` subject. */
export function addressOf(subject: string): string {
  return subject.slice('email:'.length);
}

/** Six digits, uniform over 000000 to 999999 (rejection sampling, no modulo bias). */
export function newEmailCode(): string {
  const limit = 4_294_000_000; // largest multiple of 10^6 below 2^32
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1)) as unknown as [number];
    if (n < limit) return String(n % 1_000_000).padStart(6, '0');
  }
}

/** What the person typed, reduced to digits; null unless exactly six remain. */
export function typedCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  const digits = input.replace(/[\s-]/g, '');
  return /^[0-9]{6}$/.test(digits) ? digits : null;
}

/** Constant-time comparison of two six-digit codes. */
export function sameCode(expected: string, typed: string): boolean {
  const a = Buffer.from(expected.padEnd(6, '\0').slice(0, 6));
  const b = Buffer.from(typed.padEnd(6, '\0').slice(0, 6));
  return timingSafeEqual(a, b) && expected.length === 6 && typed.length === 6;
}

/** The mail (docs/copy.md, "Code mail"). */
export function codeMail(
  product: string,
  operator: string,
  code: string,
): { subject: string; text: string } {
  return {
    subject: `Your code for ${product}`,
    text: [
      `Your code to confirm your age for ${product} is:`,
      '',
      `    ${code}`,
      '',
      'It is valid for 10 minutes.',
      '',
      `If you did not ask for this code, you can ignore this mail.`,
      '',
      `${operator}`,
      '',
    ].join('\n'),
  };
}

/** The mail for the deletion page (docs/copy.md, "Deletion code mail"). */
export function deleteMail(operator: string, code: string): { subject: string; text: string } {
  return {
    subject: 'Your code to delete your age confirmation',
    text: [
      `Your code to delete your age confirmation with ${operator} is:`,
      '',
      `    ${code}`,
      '',
      'It is valid for 10 minutes.',
      '',
      'If you did not ask for this code, you can ignore this mail. Nothing will be deleted.',
      '',
      `${operator}`,
      '',
    ].join('\n'),
  };
}
