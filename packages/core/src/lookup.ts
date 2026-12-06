// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lookup (DAC 5.5) and deletion (DAC 5.7, spec 5.7) by subject. Both run the
// derivation only after the app's signature has been verified (M5).

import { normaliseSubject } from '@herodes/dac-client';
import {
  deriveKeys,
  identifierInput,
  needsRefresh,
  recordExpiry,
  scopeFor,
} from '@herodes/formats';
import type { Db } from 'mongodb';
import type { DacResult } from './answers.js';
import type { HerodesConfig } from './config/types.js';
import { ConfigError } from './errors.js';
import { RecordStore } from './records.js';
import { confirmationCounts, readRecord, type SubjectKeys } from './subject.js';
import type { Tenant } from './tenant.js';

type Derive = (tenant: Tenant, app: string, subject: string) => Promise<SubjectKeys>;

const DAY = 86_400;

/**
 * `confirmed` only for a live, opened confirmation that the app's default
 * profile accepts (DAC lookups name no profile) and that is not due for
 * re-verification; refreshes `x` (spec 4.3).
 */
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
  const content = record?.content;
  if (
    !record ||
    !content ||
    !confirmationCounts(app.config.profiles[app.config.defaultProfile], content)
  )
    return 'not_confirmed';
  const r = tenant.config.reverifyDays;
  if (r !== null && content.at + r * DAY <= now) return 'not_confirmed';
  const x = recordExpiry(content, {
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

/**
 * `herodes delete` (spec 5.7): for requests that reach the operator by other
 * means. Runs outside the server, so it derives without the server's
 * semaphore. `app` is needed for `account:` subjects (their scope is the app)
 * and ignored for the others. Says nothing about whether a record existed.
 */
export async function deleteForOperator(
  config: HerodesConfig,
  tenantId: string,
  db: Db,
  rawSubject: string,
  appId?: string,
): Promise<void> {
  const tenant = config.tenants[tenantId];
  if (!tenant) throw new ConfigError('no such tenant in the configuration');
  let subject: string;
  try {
    subject = normaliseSubject(rawSubject);
  } catch {
    throw new ConfigError('the subject is not a valid DAC subject');
  }
  if (appId !== undefined && !(appId in tenant.apps)) {
    throw new ConfigError('no such app in the tenant');
  }
  if (subject.startsWith('account:') && appId === undefined) {
    throw new ConfigError('an account: subject needs --app');
  }
  const app = appId ?? (Object.keys(tenant.apps)[0] as string);
  const keys = await deriveKeys(
    identifierInput(tenantId, scopeFor(subject, app), subject),
    tenant.secret,
  );
  await new RecordStore(db, tenantId).delete(keys.lookupId);
}
