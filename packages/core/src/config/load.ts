// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loads and checks the configuration file (spec 8.1). Fail closed: anything
// invalid throws ConfigError and the server refuses to start (CLAUDE.md rule 9).
// Error messages name the rule that failed, never a value from the file or the
// environment, so they can be printed.

import { METHOD_PATTERN, PROFILE_PATTERN, TENANT_SECRET_LENGTH } from '@herodes/formats';
import Ajv2020 from 'ajv/dist/2020.js';
import { parse as parseYaml } from 'yaml';
import type { DriverRegistry, MethodDescriptor } from '../driver-api.js';
import { ConfigError } from '../errors.js';
import { loadSigningKeys } from '../keys.js';
import { DEFAULT_RATE_LIMITS } from '../ratelimit.js';
import schema from './schema.json' with { type: 'json' };
import type { AppConfig, HerodesConfig, ProfileConfig, TenantConfig } from './types.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

type Env = Record<string, string | undefined>;

const ajv = new Ajv2020({ strict: true, allErrors: false });
const validateFile = ajv.compile(schema);

const DEFAULT_TIMING = {
  tokenFloorMs: 150,
  tokenJitterMs: 50,
  lookupFloorMs: 250,
  lookupJitterMs: 50,
};
const DEFAULT_DERIVATION = { concurrency: 2, queue: 16 };
const DEFAULT_INACTIVITY_DAYS = 730;

function decodeSecret(value: string | undefined): Uint8Array {
  if (value === undefined) throw new ConfigError('a tenant secret environment variable is not set');
  const v = value.trim();
  const ok = /^[A-Za-z0-9_-]{43}$/.test(v) || /^[A-Za-z0-9+/]{43}=$/.test(v);
  const bytes = ok
    ? new Uint8Array(Buffer.from(v, v.endsWith('=') ? 'base64' : 'base64url'))
    : null;
  if (!bytes || bytes.length !== TENANT_SECRET_LENGTH) {
    throw new ConfigError('a tenant secret is not 32 bytes in base64url');
  }
  return bytes;
}

/** The SMTP URL of a tenant (spec 5.2): `smtp://` or `smtps://`, from the environment only. */
function smtpUrl(value: string | undefined): string {
  if (value === undefined)
    throw new ConfigError('a tenant SMTP URL environment variable is not set');
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigError('a tenant SMTP URL is not a URL');
  }
  if ((url.protocol !== 'smtp:' && url.protocol !== 'smtps:') || url.hostname === '') {
    throw new ConfigError('a tenant SMTP URL must be smtp:// or smtps:// with a host');
  }
  // The mail library reads URL parameters as options (a logger among them): only
  // `requireTLS=false`, for a local mail catcher, is allowed.
  for (const [key, v] of url.searchParams) {
    if (key !== 'requireTLS' || v !== 'false') {
      throw new ConfigError('a tenant SMTP URL may carry no parameter but requireTLS=false');
    }
  }
  return value.trim();
}

/** Reads the method descriptors of every registered driver once, for the checks below. */
function methodTable(registry: DriverRegistry): Map<string, MethodDescriptor> {
  const table = new Map<string, MethodDescriptor>();
  for (const [id, factory] of registry) {
    for (const m of factory().methods) table.set(`${id}:${m.id}`, m);
  }
  return table;
}

function checkProfile(
  profile: ProfileConfig,
  tenant: Omit<TenantConfig, 'secret' | 'signingKeys' | 'smtpUrl'>,
  methods: Map<string, MethodDescriptor>,
): void {
  const all = [...profile.methods, ...(profile.fallback ?? [])];
  for (const id of all) {
    if (!METHOD_PATTERN.test(id))
      throw new ConfigError('a method id does not match the method pattern');
    const driver = id.slice(0, id.indexOf(':'));
    const m = methods.get(id);
    if (!m) throw new ConfigError('a profile names a method no registered driver offers');
    const driverCfg = tenant.drivers[driver];
    if (!driverCfg)
      throw new ConfigError('a profile names a method of a driver the tenant does not configure');
    if (m.paid && !driverCfg.costCap) {
      throw new ConfigError('a paid method is used without a costCap for its driver');
    }
  }
  if (profile.fallback?.some((id) => profile.methods.includes(id))) {
    throw new ConfigError('a method is listed in both methods and fallback of a profile');
  }
  for (const id of profile.methods) {
    const m = methods.get(id) as MethodDescriptor;
    if (profile.euCertifiedOnly && (!m.euCertified || m.assurance !== 'verified')) {
      throw new ConfigError(
        'a euCertifiedOnly profile lists a method that is not EU-certified and verified',
      );
    }
    if (profile.zkpOnly && !m.zkp) {
      throw new ConfigError('a zkpOnly profile lists a method that is not a zero-knowledge proof');
    }
    if (profile.doubleBlindOnly && !m.doubleBlind) {
      throw new ConfigError('a doubleBlindOnly profile lists a method that is not double-blind');
    }
  }
}

function checkApp(
  app: AppConfig,
  tenant: Omit<TenantConfig, 'secret' | 'signingKeys' | 'smtpUrl'>,
  methods: Map<string, MethodDescriptor>,
): void {
  if (!(app.defaultProfile in app.profiles)) {
    throw new ConfigError('an app names a default profile it does not have');
  }
  const kids = new Set(app.keys.map((k) => k.kid));
  if (kids.size !== app.keys.length) throw new ConfigError('an app lists the same kid twice');
  for (const uri of app.returnUris) {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      throw new ConfigError('a return URI is not an absolute URL');
    }
    // Plain http only for loopback hosts, for an app in local development (as
    // the reference client allows a loopback issuer); never for a real host.
    const loopbackHttp = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
    if (
      (url.protocol !== 'https:' && !loopbackHttp) ||
      url.hash !== '' ||
      url.username !== '' ||
      url.password !== ''
    ) {
      throw new ConfigError(
        'a return URI must be https (http only for loopback) without fragment or credentials',
      );
    }
  }
  for (const [name, profile] of Object.entries(app.profiles)) {
    if (!PROFILE_PATTERN.test(name))
      throw new ConfigError('a profile name does not match the profile pattern');
    checkProfile(profile, tenant, methods);
  }
}

/**
 * Parses, validates and resolves the configuration. `drivers` is the registry
 * of the server's composition file; every method a profile names must exist there.
 */
export function loadConfig(yamlText: string, env: Env, drivers: DriverRegistry): HerodesConfig {
  let doc: unknown;
  try {
    doc = parseYaml(yamlText, { maxAliasCount: 0 });
  } catch {
    throw new ConfigError('configuration is not valid YAML');
  }
  if (!validateFile(doc)) {
    const e = validateFile.errors?.[0];
    // The schema path names the rule; the instance path could hold names from the file.
    throw new ConfigError(
      `configuration invalid: ${e?.keyword ?? 'schema'} at ${e?.schemaPath ?? '#'}`,
    );
  }
  const file = doc as {
    publicUrl: string;
    timing?: Partial<HerodesConfig['timing']>;
    rateLimits?: Partial<HerodesConfig['rateLimits']>;
    derivation?: Partial<HerodesConfig['derivation']>;
    tenants: Record<string, Partial<TenantConfig> & Record<string, unknown>>;
  };
  const methods = methodTable(drivers);
  const tenants: Record<string, TenantConfig> = {};
  for (const [id, t] of Object.entries(file.tenants)) {
    const apps: Record<string, AppConfig> = {};
    for (const [appId, a] of Object.entries(t.apps as Record<string, AppConfig>)) {
      apps[appId] = { ...a, rememberConfirmations: a.rememberConfirmations ?? true };
    }
    const base = {
      operator: t.operator as string,
      regulation: t.regulation as string,
      complaintContact: t.complaintContact as string,
      privacyUrl: t.privacyUrl as string,
      imprintUrl: (t.imprintUrl as string | null | undefined) ?? null,
      feedbackUrl: t.feedbackUrl ?? null,
      secretEnv: t.secretEnv as string,
      signingKeysEnv: t.signingKeysEnv as string,
      smtp: t.smtp as TenantConfig['smtp'],
      reverifyDays: t.reverifyDays ?? null,
      inactivityDays: t.inactivityDays === undefined ? DEFAULT_INACTIVITY_DAYS : t.inactivityDays,
      paidBlockDays: t.paidBlockDays ?? null,
      drivers: t.drivers as TenantConfig['drivers'],
      apps,
    };
    for (const [driver, driverCfg] of Object.entries(base.drivers)) {
      if (!drivers.has(driver))
        throw new ConfigError('a tenant configures a driver that is not registered');
      // Spec 5.4: a driver that can bill is not loaded without a cap, used in a profile or not.
      const paid = [...methods].some(([id, m]) => m.paid && id.startsWith(`${driver}:`));
      if (paid && !driverCfg.costCap) {
        throw new ConfigError('a driver with paid methods is configured without a costCap');
      }
    }
    for (const app of Object.values(apps)) checkApp(app, base, methods);
    const signingRaw = env[base.signingKeysEnv];
    if (signingRaw === undefined) {
      throw new ConfigError('a tenant signing keys environment variable is not set');
    }
    tenants[id] = {
      ...base,
      secret: decodeSecret(env[base.secretEnv]),
      signingKeys: loadSigningKeys(signingRaw),
      smtpUrl: smtpUrl(env[base.smtp.urlEnv]),
    };
  }
  // Tenant separation (spec 2.3): no two tenants share a secret or signing keys,
  // not even by naming the same environment variable.
  const named = Object.values(tenants).flatMap((t) => [t.secretEnv, t.signingKeysEnv]);
  if (new Set(named).size !== named.length) {
    throw new ConfigError('two tenants name the same secret or signing keys variable');
  }
  return {
    publicUrl: file.publicUrl,
    timing: { ...DEFAULT_TIMING, ...file.timing },
    rateLimits: { ...DEFAULT_RATE_LIMITS, ...file.rateLimits },
    derivation: { ...DEFAULT_DERIVATION, ...file.derivation },
    tenants,
  };
}
