// SPDX-License-Identifier: AGPL-3.0-or-later
//
// From a subject to its record: the gated derivation (spec 4.2, M5) and the
// record read. Argon2id runs only here, only under the semaphore, and only
// for subjects that are authenticated: vouched by a verified app signature or
// confirmed by code. `onDerive` lets tests count the runs.

import {
  type ConfirmedContent,
  type DerivedKeys,
  deriveKeys,
  identifierInput,
  openRecord,
  type RecordContent,
  scopeFor,
} from '@herodes/formats';
import type { ProfileConfig } from './config/types.js';
import type { Semaphore } from './semaphore.js';
import type { Tenant } from './tenant.js';

export type SubjectKeys = DerivedKeys;

export interface DeriveHooks {
  /** Called right before each Argon2id run (tests only). */
  onDerive?: () => void;
}

export function createDeriver(semaphore: Semaphore, hooks: DeriveHooks = {}) {
  return (tenant: Tenant, app: string, subject: string): Promise<SubjectKeys> =>
    semaphore.run(() => {
      hooks.onDerive?.();
      const input = identifierInput(tenant.id, scopeFor(subject, app), subject);
      return deriveKeys(input, tenant.config.secret);
    });
}

export interface ReadRecord {
  content: RecordContent;
  x: Date;
}

/**
 * The record under these keys, or null. A record past its expiry counts as
 * absent even before MongoDB's TTL monitor removes it; one that does not open
 * (a rotated secret, a damaged document) counts as absent too.
 */
export async function readRecord(
  tenant: Tenant,
  keys: SubjectKeys,
  now: number,
): Promise<ReadRecord | null> {
  const stored = await tenant.records.read(keys.lookupId);
  if (!stored || stored.x.getTime() <= now * 1000) return null;
  try {
    return {
      content: openRecord(stored.c, keys.contentKey, tenant.id, keys.lookupId),
      x: stored.x,
    };
  } catch {
    return null;
  }
}

/**
 * Whether a stored confirmation counts for this profile: only if the profile
 * offers the method it came from, in `methods` or `fallback` (spec 3.1 step 5).
 * So `euCertifiedOnly`, `zkpOnly` and `doubleBlindOnly` also limit which past
 * confirmations are accepted, not only which methods are shown, and removing
 * a method from a profile retires the confirmations it produced there. One
 * that does not count is treated as absent: the person verifies again, and
 * the new confirmation replaces it.
 */
export function confirmationCounts(
  profile: ProfileConfig | undefined,
  content: RecordContent,
): content is ConfirmedContent {
  if (content.k !== 'c' || !profile) return false;
  return profile.methods.includes(content.m) || (profile.fallback ?? []).includes(content.m);
}
