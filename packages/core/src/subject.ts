// SPDX-License-Identifier: AGPL-3.0-or-later
//
// From a subject to its record: the gated derivation (spec 4.2, M5) and the
// record read. Argon2id runs only here, only under the semaphore, and only
// for subjects that are authenticated: vouched by a verified app signature or
// confirmed by code. `onDerive` lets tests count the runs.

import {
  type DerivedKeys,
  deriveKeys,
  identifierInput,
  openRecord,
  type RecordContent,
  scopeFor,
} from '@herodes/formats';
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
