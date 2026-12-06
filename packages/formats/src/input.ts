// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Identifier input, spec 4.1:
//   input = "herodes/v1/id" 0x00 tenant 0x00 scope 0x00 subject

import { nulJoin } from './bytes.js';

const TENANT = /^[a-z0-9-]{1,32}$/;
const APP_ID = /^[a-z0-9-]{1,64}$/;

export class FormatInputError extends Error {
  override name = 'FormatInputError';
}

/**
 * The scope that keeps `account:` subjects apart between apps (brief 3.2):
 * the app id for `account:` subjects, empty for everything else.
 */
export function scopeFor(subject: string, appId: string): string {
  if (!APP_ID.test(appId)) throw new FormatInputError('invalid app id');
  return subject.startsWith('account:') ? appId : '';
}

/**
 * Builds the identifier input. `subject` must already be normalised (DAC 3);
 * this function does not normalise, it only refuses what can never be valid.
 */
export function identifierInput(tenant: string, scope: string, subject: string): Uint8Array {
  if (!TENANT.test(tenant)) throw new FormatInputError('invalid tenant');
  if (scope !== '' && !APP_ID.test(scope)) throw new FormatInputError('invalid scope');
  if (subject === '' || subject.includes('\0')) throw new FormatInputError('invalid subject');
  if (subject.startsWith('account:') !== (scope !== '')) {
    throw new FormatInputError('scope does not match subject');
  }
  return nulJoin('herodes/v1/id', tenant, scope, subject);
}
