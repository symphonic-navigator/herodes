// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lookup (DAC 5.5) and deletion (DAC 5.7, spec 5.7) by subject. Both run the
// derivation only after the app's signature has been verified (M5).

import { needsRefresh, recordExpiry } from '@herodes/formats';
import type { DacResult } from './answers.js';
import { readRecord, type SubjectKeys } from './subject.js';
import type { Tenant } from './tenant.js';

type Derive = (tenant: Tenant, app: string, subject: string) => Promise<SubjectKeys>;

const DAY = 86_400;

/** `confirmed` only for a live, opened confirmation not due for re-verification; refreshes `x` (spec 4.3). */
export async function lookup(
  derive: Derive,
  tenant: Tenant,
  appId: string,
  subject: string,
  now: number,
): Promise<DacResult> {
  const app = tenant.apps.get(appId);
  const keys = await derive(tenant, appId, subject);
  if (!app?.config.rememberConfirmations) return 'not_confirmed';
  const record = await readRecord(tenant, keys, now);
  if (record?.content.k !== 'c') return 'not_confirmed';
  const r = tenant.config.reverifyDays;
  if (r !== null && record.content.at + r * DAY <= now) return 'not_confirmed';
  const x = recordExpiry(record.content, {
    reverifyDays: r,
    inactivityDays: tenant.config.inactivityDays,
    lastUse: now,
  });
  if (needsRefresh(record.x, x)) await tenant.records.touch(keys.lookupId, x);
  return 'confirmed';
}

/** Deletes whatever is stored under the subject for this tenant (and app, for `account:`). */
export async function deleteSubject(
  derive: Derive,
  tenant: Tenant,
  appId: string,
  subject: string,
): Promise<void> {
  const keys = await derive(tenant, appId, subject);
  await tenant.records.delete(keys.lookupId);
}
