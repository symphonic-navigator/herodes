// SPDX-License-Identifier: MIT
//
// Subjects (DAC 3). `normaliseSubject` is the single normalisation used by the
// Herodes server and by this client, so both derive the same bytes; it follows
// spec/v1/README.md "Normalisation, as the vectors apply it" exactly.

import { DacSubjectError } from './errors';

const MAX_BYTES = 320;
const PROVIDER = /^[a-z0-9-]{1,32}$/;
const encoder = new TextEncoder();

/**
 * Normalises a subject: trim, lower-case the type, lower-case `email`
 * addresses, nothing else. Throws `DacSubjectError` for anything DAC 3 does
 * not allow, including more than 320 bytes of UTF-8 after normalisation.
 */
export function normaliseSubject(raw: string): string {
  if (typeof raw !== 'string') throw new DacSubjectError();
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(':');
  if (colon < 0) throw new DacSubjectError();
  // Locale-independent on purpose: toLocaleLowerCase would differ by system locale.
  const type = trimmed.slice(0, colon).toLowerCase();
  const value = trimmed.slice(colon + 1);
  if (value === '') throw new DacSubjectError();
  if (type !== 'email' && type !== 'account' && !PROVIDER.test(type)) {
    throw new DacSubjectError();
  }
  const subject = `${type}:${type === 'email' ? value.toLowerCase() : value}`;
  if (encoder.encode(subject).length > MAX_BYTES) throw new DacSubjectError();
  return subject;
}

function providerId(id: string | number): string {
  if (typeof id === 'number') {
    if (!Number.isSafeInteger(id) || id < 0) throw new DacSubjectError();
    return String(id);
  }
  if (typeof id !== 'string' || id === '') throw new DacSubjectError();
  return id;
}

/**
 * Builds the subject for the common sign-in cases (brief 3.1). Each returns a
 * normalised subject. Only pass what the app or its sign-in provider has
 * confirmed: a signed request vouches for it (DAC 3).
 */
export const subjectFor = {
  /** An address the app confirmed itself (email code, password sign-up with confirmation). */
  email(confirmedAddress: string): string {
    if (typeof confirmedAddress !== 'string') throw new DacSubjectError();
    return normaliseSubject(`email:${confirmedAddress.trim()}`);
  },

  /** Google sign-in: Google has confirmed the address, so it is always `email:`. */
  google(profile: { email: string }): string {
    return subjectFor.email(profile.email);
  },

  /**
   * Discord: the address only with the `email` scope and only when Discord
   * reports it verified; otherwise the Discord user id.
   */
  discord(user: { id: string; email?: string | null; verified: boolean }): string {
    if (user.verified === true && typeof user.email === 'string' && user.email.trim() !== '') {
      return subjectFor.email(user.email);
    }
    return normaliseSubject(`discord:${providerId(user.id)}`);
  },

  /**
   * GitHub: the primary address when GitHub reports it verified (it may be
   * private and absent); otherwise the GitHub user id.
   */
  github(user: {
    id: string | number;
    primaryEmail?: { email: string; verified: boolean } | null;
  }): string {
    const primary = user.primaryEmail;
    if (primary?.verified === true && typeof primary.email === 'string' && primary.email.trim()) {
      return subjectFor.email(primary.email);
    }
    return normaliseSubject(`github:${providerId(user.id)}`);
  },

  /** Passkey or token only: the app's own account id. Valid only for this app (DAC 5.5). */
  account(id: string): string {
    if (typeof id !== 'string' || id === '') throw new DacSubjectError();
    return normaliseSubject(`account:${id}`);
  },
};
