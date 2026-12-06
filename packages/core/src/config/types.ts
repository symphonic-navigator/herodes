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

export interface CostCap {
  perDay: number;
  perMonth: number;
}

export interface DriverConfig {
  costCap?: CostCap;
  [key: string]: unknown;
}

export interface TenantConfig {
  operator: string;
  regulation: string;
  complaintContact: string;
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

export interface HerodesConfig {
  publicUrl: string;
  timing: TimingConfig;
  derivation: { concurrency: number; queue: number };
  tenants: Record<string, TenantConfig>;
}
