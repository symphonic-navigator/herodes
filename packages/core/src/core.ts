// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The core at run time: every tenant with its drivers, the derivation
// semaphore, and the operations behind the DAC endpoints and the flow pages.
// The HTTP layer (apps/server) only parses, renders and holds latency floors.

import type { Redis } from 'ioredis';
import type { Db } from 'mongodb';
import { signAnswer } from './answers.js';
import { type Clock, seconds, systemClock } from './clock.js';
import { redeemCode } from './codes.js';
import type { HerodesConfig } from './config/types.js';
import { type DriverRegistry, isOutcome, type Outcome } from './driver-api.js';
import type { Mailer } from './email.js';
import { InvalidRequest } from './errors.js';
import { FlowEngine } from './flow.js';
import { publicJwks } from './keys.js';
import { deleteSubject, lookup } from './lookup.js';
import { verifyAppMessage } from './messages.js';
import { type BlockingVariant, pushRequest } from './par.js';
import { Semaphore } from './semaphore.js';
import { createDeriver, type DeriveHooks } from './subject.js';
import { createTenant, metadata, type Tenant } from './tenant.js';

export interface CoreDeps {
  config: HerodesConfig;
  drivers: DriverRegistry;
  redis: Redis;
  db: Db;
  clock?: Clock;
  hooks?: DeriveHooks;
  /** The mailer for a tenant's code mails (spec 5.2). */
  mailer: (tenant: Tenant) => Mailer;
}

export class Core {
  readonly tenants = new Map<string, Tenant>();
  readonly flows: FlowEngine;
  readonly semaphore: Semaphore;
  readonly clock: Clock;
  readonly #redis: Redis;
  readonly #derive: ReturnType<typeof createDeriver>;

  private constructor(
    readonly config: HerodesConfig,
    redis: Redis,
    clock: Clock,
    hooks: DeriveHooks,
    mailer: (tenant: Tenant) => Mailer,
  ) {
    this.#redis = redis;
    this.clock = clock;
    this.semaphore = new Semaphore(config.derivation.concurrency, config.derivation.queue);
    this.#derive = createDeriver(this.semaphore, hooks);
    this.flows = new FlowEngine({ redis, clock, derive: this.#derive, mailer });
  }

  static async create(deps: CoreDeps): Promise<Core> {
    const core = new Core(
      deps.config,
      deps.redis,
      deps.clock ?? systemClock,
      deps.hooks ?? {},
      deps.mailer,
    );
    for (const id of Object.keys(deps.config.tenants)) {
      core.tenants.set(
        id,
        await createTenant(id, deps.config, deps.drivers, deps.db, core.clock, (t, d, r, o) =>
          core.report(t, d, r, o),
        ),
      );
    }
    return core;
  }

  private now(): number {
    return seconds(this.clock);
  }

  tenant(id: string): Tenant | undefined {
    return this.tenants.get(id);
  }

  metadata(tenant: Tenant): Record<string, unknown> {
    return metadata(tenant);
  }

  jwks(tenant: Tenant) {
    return publicJwks(tenant.config.signingKeys, this.now());
  }

  /** The driver's way back (spec 6.3). Anything but the three outcomes is refused. */
  async report(tenant: Tenant, driver: string, reference: string, outcome: Outcome): Promise<void> {
    if (!isOutcome(outcome))
      throw new TypeError('a driver may report only adult, not_adult or failed');
    await this.flows.deposit(tenant, driver, reference, outcome);
  }

  /** DAC 5.1. */
  async par(tenant: Tenant, raw: string): Promise<{ requestUri: string; expiresIn: number }> {
    const { app, claims } = await verifyAppMessage(tenant, this.#redis, raw, 'request', this.now());
    const variant: BlockingVariant =
      (claims.blocking_variant as BlockingVariant | undefined) ??
      (app.config.maliciousCompliance ? 'malicious_compliance' : 'restricted');
    return pushRequest(
      this.#redis,
      tenant,
      {
        app: app.id,
        jti: claims.jti,
        state: claims.state as string,
        returnUri: claims.return_uri as string,
        profile: (claims.profile as string | undefined) ?? app.config.defaultProfile,
        variant,
        ...(typeof claims.subject === 'string' ? { subject: claims.subject } : {}),
        ...(typeof claims.confirm_email === 'string' ? { confirmEmail: claims.confirm_email } : {}),
      },
      this.now(),
    );
  }

  /** DAC 5.4: the signed answer the code holds. */
  async token(tenant: Tenant, raw: string): Promise<string> {
    const { app, claims } = await verifyAppMessage(tenant, this.#redis, raw, 'redeem', this.now());
    const answer = await redeemCode(this.#redis, tenant, app.id, claims.code as string, this.now());
    if (!answer) throw new InvalidRequest();
    return answer;
  }

  /** DAC 5.5. */
  async lookup(tenant: Tenant, raw: string): Promise<string> {
    const { app, claims } = await verifyAppMessage(tenant, this.#redis, raw, 'lookup', this.now());
    const result = await lookup(this.#derive, tenant, app.id, claims.subject as string, this.now());
    return signAnswer(tenant.signer, {
      iss: tenant.issuer,
      aud: app.id,
      iat: this.now(),
      req: claims.jti,
      result,
    });
  }

  /** DAC 5.7. */
  async delete(tenant: Tenant, raw: string): Promise<void> {
    const { app, claims } = await verifyAppMessage(tenant, this.#redis, raw, 'delete', this.now());
    await deleteSubject(this.#derive, tenant, app.id, claims.subject as string);
  }
}
