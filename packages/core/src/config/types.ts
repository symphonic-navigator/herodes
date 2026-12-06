// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The configuration as the loader returns it (spec 8.1). Secrets are resolved
// from the environment variables the file names; the file never holds them.

import type { SigningKeySet } from '../keys.js';

export interface ProfileConfig {
  /** Display order is this order. */
  methods: string[];
  /** Shown below the main methods; the switches below do not apply to it (spec 6.2). */
  fallback?: string[];
  euCertifiedOnly?: boolean;
  zkpOnly?: boolean;
  /** Only double-blind methods (spike 1D, for France and Italy). */
  doubleBlindOnly?: boolean;
}

export interface AppKeyConfig {
  kid: string;
  jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
}

export interface AppConfig {
  product: string;
  maliciousCompliance: boolean;
  /** false: confirmations are neither stored nor used for this app (spike 1D). Default true. */
  rememberConfirmations: boolean;
  keys: AppKeyConfig[];
  returnUris: string[];
  defaultProfile: string;
  profiles: Record<string, ProfileConfig>;
}

export interface CostCapConfig {
  perDay: number;
  perMonth: number;
}

export interface DriverConfig {
  costCap?: CostCapConfig;
  [key: string]: unknown;
}

export interface TenantConfig {
  operator: string;
  regulation: string;
  complaintContact: string;
  /** The privacy notice, linked from every hosted page (GDPR Art. 13). */
  privacyUrl: string;
  /** The operator's imprint, linked from every hosted page when set. */
  imprintUrl: string | null;
  feedbackUrl: string | null;
  secretEnv: string;
  signingKeysEnv: string;
  smtp: { urlEnv: string; from: string };
  reverifyDays: number | null;
  inactivityDays: number | null;
  paidBlockDays: number | null;
  drivers: Record<string, DriverConfig>;
  apps: Record<string, AppConfig>;
  /** Resolved from `secretEnv`: 32 bytes. */
  secret: Uint8Array;
  /** Resolved from `signingKeysEnv`. */
  signingKeys: SigningKeySet;
  /** Resolved from `smtp.urlEnv`: an `smtp:` or `smtps:` URL, credentials included. */
  smtpUrl: string;
}

export interface TimingConfig {
  tokenFloorMs: number;
  tokenJitterMs: number;
  lookupFloorMs: number;
  lookupJitterMs: number;
}

/** Spec 5.1 and DAC 8. Each is a count per window; the defaults are the spec's table. */
export interface RateLimitConfig {
  /** Per client address, every browser endpoint, per minute. */
  clientPerMinute: number;
  /** Per client address, the server-to-server DAC endpoints, per minute. */
  clientApiPerMinute: number;
  /** Per client address, `start`, per 10 minutes. */
  startPer10Minutes: number;
  /** Per app, `par`, per minute. */
  parPerMinute: number;
  /** Per app, `token`, per minute. */
  tokenPerMinute: number;
  /** Per app, `lookup` and `delete` together, per minute. */
  lookupPerMinute: number;
  /** Per email address, codes sent across all flows and deletions, per hour (S1). */
  codesPerAddressPerHour: number;
  /** Per client address, codes sent, per hour. */
  codesPerClientPerHour: number;
  /** Per client address, paid sessions started, per UTC day (cost cap protection). */
  paidPerClientPerDay: number;
  /** Per authenticated identifier, paid sessions started, per UTC day. */
  paidPerIdentifierPerDay: number;
}

export interface HerodesConfig {
  publicUrl: string;
  timing: TimingConfig;
  rateLimits: RateLimitConfig;
  derivation: { concurrency: number; queue: number };
  tenants: Record<string, TenantConfig>;
}
