// SPDX-License-Identifier: MIT
//
// When an app sends a person through the age check (brief 3.2a). The app
// decides; this does nothing clever:
// - `signup`: new accounts are checked before they can be used.
// - `existing`: accounts that predate the gate keep working for a grace
//   period that starts when the app turned the gate on for that account,
//   then are checked at the next sign-in.
// A confirmed account is always let through. Keep the grace period shorter
// than the window the applicable law gives for existing accounts (spec 14).

export interface GateAccount {
  /** NumericDate seconds when the app recorded a `confirmed` answer, if ever. */
  confirmedAt?: number | null;
  /** NumericDate seconds when the grace period for this account started. */
  gateStartedAt?: number | null;
}

export interface GatePolicy {
  mode: 'signup' | 'existing';
  /** Days an existing account may be used without a check; 0 means none. */
  graceDays: number;
}

export type GateDecision = 'allow' | 'check';

const DAY = 86_400;

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** `now` is NumericDate seconds. An account without `gateStartedAt` has no grace left. */
export function gateDecision(account: GateAccount, policy: GatePolicy, now: number): GateDecision {
  if (!Number.isFinite(policy.graceDays) || policy.graceDays < 0) {
    throw new RangeError('graceDays must be a non-negative number');
  }
  if (policy.mode !== 'signup' && policy.mode !== 'existing') {
    throw new RangeError('mode must be signup or existing');
  }
  // Only a real time counts: a stored null or a string means "never".
  if (isTime(account.confirmedAt)) return 'allow';
  if (policy.mode === 'signup') return 'check';
  if (!isTime(account.gateStartedAt)) return 'check';
  return now < account.gateStartedAt + policy.graceDays * DAY ? 'allow' : 'check';
}
