// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One tenant at run time (spec 2.3): its configuration, keys, apps, drivers,
// record collection and Redis prefix. Every core function works on exactly one
// Tenant; none takes two.

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { type CryptoKey, importJWK } from 'jose';
import type { Db } from 'mongodb';
import type { Clock } from './clock.js';
import type { AppConfig, HerodesConfig, TenantConfig } from './config/types.js';
import type {
  Driver,
  DriverContext,
  DriverRegistry,
  MethodDescriptor,
  Outcome,
  RouteHandler,
} from './driver-api.js';
import { ConfigError } from './errors.js';
import { type ActiveKey, activeSigningKey } from './keys.js';
import { RecordStore } from './records.js';

export interface AppRuntime {
  id: string;
  config: AppConfig;
  /** Registered public keys by kid. */
  keys: Map<string, CryptoKey>;
}

export interface DriverRoutes {
  get: Map<string, RouteHandler>;
  post: Map<string, RouteHandler>;
}

export interface Tenant {
  id: string;
  config: TenantConfig;
  /** `https://age.example.org/t/<tenant>` (DAC 2). */
  issuer: string;
  publicUrl: string;
  apps: Map<string, AppRuntime>;
  signer: ActiveKey;
  /** 32 bytes derived from the tenant secret, for the HMACs that name Redis keys. */
  redisKey: Uint8Array;
  /** Prefix of every Redis key of this tenant. */
  prefix: string;
  drivers: Map<string, Driver>;
  routes: Map<string, DriverRoutes>;
  /** Methods by `<driver>:<method>`. */
  methods: Map<string, MethodDescriptor>;
  records: RecordStore;
}

export type AttemptLookup = (
  tenant: Tenant,
  driver: string,
  req: Request,
) => Promise<string | null>;

export type Reporter = (
  tenant: Tenant,
  driver: string,
  reference: string,
  outcome: Outcome,
) => Promise<void>;

async function importApp(id: string, config: AppConfig): Promise<AppRuntime> {
  const keys = new Map<string, CryptoKey>();
  for (const k of config.keys) {
    try {
      keys.set(k.kid, (await importJWK({ ...k.jwk }, 'ES256')) as CryptoKey);
    } catch {
      throw new ConfigError('an app key is not a valid P-256 public key');
    }
  }
  return { id, config, keys };
}

export async function createTenant(
  id: string,
  herodes: HerodesConfig,
  registry: DriverRegistry,
  db: Db,
  clock: Clock,
  report: Reporter,
  attemptOf: AttemptLookup = async () => null,
): Promise<Tenant> {
  const config = herodes.tenants[id];
  if (!config) throw new ConfigError('unknown tenant');
  const apps = new Map<string, AppRuntime>();
  for (const [appId, app] of Object.entries(config.apps))
    apps.set(appId, await importApp(appId, app));
  const records = new RecordStore(db, id);
  await records.init();
  const tenant: Tenant = {
    id,
    config,
    issuer: `${herodes.publicUrl}/t/${id}`,
    publicUrl: herodes.publicUrl,
    apps,
    signer: await activeSigningKey(config.signingKeys),
    redisKey: hmac(sha256, config.secret, new TextEncoder().encode('herodes/v1/redis-key')),
    prefix: `h:${id}:`,
    drivers: new Map(),
    routes: new Map(),
    methods: new Map(),
    records,
  };
  for (const [driverId, driverConfig] of Object.entries(config.drivers)) {
    const factory = registry.get(driverId);
    if (!factory) throw new ConfigError('a tenant configures a driver that is not registered');
    const driver = factory();
    const ctx: DriverContext = {
      tenant: id,
      clock,
      report: (reference, outcome) => report(tenant, driverId, reference, outcome),
      attemptOf: (req) => attemptOf(tenant, driverId, req),
      publicUrl: (path) =>
        `${herodes.publicUrl}/t/${id}/drivers/${driverId}${path.startsWith('/') ? path : `/${path}`}`,
    };
    try {
      await driver.configure(driverConfig, ctx);
    } catch {
      throw new ConfigError('a driver refused its configuration');
    }
    const routes: DriverRoutes = { get: new Map(), post: new Map() };
    driver.routes({
      get: (path, handler) => routes.get.set(path, handler),
      post: (path, handler) => routes.post.set(path, handler),
    });
    tenant.drivers.set(driverId, driver);
    tenant.routes.set(driverId, routes);
    for (const m of driver.methods) tenant.methods.set(`${driverId}:${m.id}`, m);
  }
  return tenant;
}

/** Tenant metadata, DAC 4.2. */
export function metadata(tenant: Tenant): Record<string, unknown> {
  const base = `${tenant.issuer}/dac/v1`;
  return {
    issuer: tenant.issuer,
    dac_versions: ['1'],
    jwks_uri: `${tenant.publicUrl}/.well-known/dac/t/${tenant.id}/jwks.json`,
    pushed_request_endpoint: `${base}/par`,
    start_endpoint: `${base}/start`,
    token_endpoint: `${base}/token`,
    lookup_endpoint: `${base}/lookup`,
    delete_endpoint: `${base}/delete`,
  };
}
