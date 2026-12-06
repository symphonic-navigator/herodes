// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Record expiry `x`, spec 4.3: always a UTC midnight (day buckets).
//   blocked:                         the day after the later of `u` and `pu`
//   confirmed, re-verification R:    the day after `at + R`
//   confirmed, no re-verification:   the day after `lastUse + inactivityDays`
//   neither set:                     the day after `lastUse + 3650 days` (the "far date", spec 14)
// "The day after t" is the midnight that starts the next UTC day, so a `t` exactly on
// midnight gives the following midnight.

import type { RecordContent } from './record.js';

const DAY = 86_400;
/** Expiry for confirmations when the tenant sets neither re-verification nor inactivity. */
export const FAR_DATE_DAYS = 3650;
/** The stored `x` is rewritten only when the new one is more than this much later. */
export const REFRESH_THRESHOLD_DAYS = 30;

export interface ExpiryOptions {
  reverifyDays: number | null;
  inactivityDays: number | null;
  /** Last use of the record, unix seconds. */
  lastUse: number;
}

function checkDays(n: number | null): void {
  if (n !== null && !(Number.isSafeInteger(n) && n > 0)) throw new RangeError('invalid days');
}

/** The UTC midnight that starts the day after the day of `t` (unix seconds). */
export function dayAfter(t: number): Date {
  if (!Number.isSafeInteger(t) || t < 0) throw new RangeError('invalid time');
  return new Date((Math.floor(t / DAY) + 1) * DAY * 1000);
}

export function recordExpiry(content: RecordContent, o: ExpiryOptions): Date {
  if (content.k === 'b') return dayAfter(Math.max(content.u, content.pu ?? 0));
  checkDays(o.reverifyDays);
  checkDays(o.inactivityDays);
  if (o.reverifyDays !== null) return dayAfter(content.at + o.reverifyDays * DAY);
  return dayAfter(o.lastUse + (o.inactivityDays ?? FAR_DATE_DAYS) * DAY);
}

/** Whether a record hit by a flow or lookup should get its new expiry written (spec 4.3). */
export function needsRefresh(storedX: Date, newX: Date): boolean {
  return newX.getTime() - storedX.getTime() > REFRESH_THRESHOLD_DAYS * DAY * 1000;
}
