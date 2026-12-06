// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Codes (DAC 5.3, 5.4): 32 random bytes in base64url (43 characters), single
// use, 60 s, bound to the app; the entry holds the signed answer, sealed under
// the code itself (sealed.ts).

import type { Redis } from 'ioredis';
import { getSealed, newSecret, putSealed, sealedKey, secretFrom } from './sealed.js';
import type { Tenant } from './tenant.js';

export const CODE_LIFETIME_SECONDS = 60;

interface CodeEntry {
  app: string;
  answer: string;
  exp: number;
}

export async function issueCode(
  redis: Redis,
  tenant: Tenant,
  app: string,
  answer: string,
  now: number,
): Promise<string> {
  const { secret, text } = newSecret();
  const entry: CodeEntry = { app, answer, exp: now + CODE_LIFETIME_SECONDS };
  await putSealed(redis, tenant, 'code', secret, entry, CODE_LIFETIME_SECONDS * 1000);
  return text;
}

/**
 * Redeems a code for the answer it holds. A code presented by another app is
 * refused and stays valid for its own; a code is redeemed at most once.
 */
export async function redeemCode(
  redis: Redis,
  tenant: Tenant,
  app: string,
  code: string,
  now: number,
): Promise<string | null> {
  const secret = secretFrom(code);
  if (!secret) return null;
  const entry = await getSealed<CodeEntry>(redis, tenant, 'code', secret);
  if (!entry || entry.app !== app || entry.exp <= now) return null;
  // Of two concurrent redemptions, only the one that deletes the entry wins.
  const deleted = await redis.del(sealedKey(tenant, 'code', secret));
  return deleted === 1 ? entry.answer : null;
}
