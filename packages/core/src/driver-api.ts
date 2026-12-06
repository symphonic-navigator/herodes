// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The driver API, spec 6.3. A driver starts a session at a proof source and
// later reports one of three outcomes through `ctx.report`. That is the only
// way back into the core: the types admit no evidence (no date of birth, no
// document, no image, no presentation), and `report` refuses anything else at
// run time too.

import type { Assurance } from '@herodes/formats';
import type { Clock } from './clock.js';

export type { Assurance };

/** The only things a proof source can tell the core (spec 3.1 steps 8 and 9). */
export type Outcome = 'adult' | 'not_adult' | 'failed';
export const OUTCOMES: readonly Outcome[] = ['adult', 'not_adult', 'failed'];

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value);
}

/** What a driver declares about each of its methods (spec 6.1). */
export interface MethodDescriptor {
  /** The method part of `<driver>:<method>`. */
  id: string;
  assurance: Assurance;
  /** Needs a cost cap (spec 5.4). */
  paid: boolean;
  /** Relies on an attestation certified under the EU Age Verification Scheme (K1). */
  euCertified: boolean;
  /** The presentation is a zero-knowledge proof (K2). */
  zkp: boolean;
  /** Neither the site learns who, nor the proof provider which site (spike 1D). */
  doubleBlind: boolean;
  /** Copy for the method choice. */
  label: string;
  hint: string;
}

/** What a driver learns about the flow it starts: where to send the browser back, and what the profile requires. */
export interface FlowHandle {
  readonly tenant: string;
  /** Absolute URL the browser returns to after the proof source. */
  readonly returnUrl: string;
  readonly requires: { readonly zkp: boolean; readonly doubleBlind: boolean };
}

export type Handover =
  | { kind: 'redirect'; url: string; reference: string }
  | { kind: 'wallet'; sameDevice: string; crossDevice: string; reference: string };

export type RouteHandler = (req: Request) => Promise<Response>;

/** Routes of one driver, mounted under `/t/<tenant>/drivers/<id>/` only. */
export interface DriverRouter {
  get(path: string, handler: RouteHandler): void;
  post(path: string, handler: RouteHandler): void;
}

export interface DriverContext {
  readonly tenant: string;
  /** The only way back into the core. A report for an unknown or finished flow is dropped silently. */
  report(reference: string, outcome: Outcome): Promise<void>;
  /** Absolute URL of a path under this driver's mount, e.g. `/complete` → `https://…/t/<tenant>/drivers/<id>/complete`. */
  publicUrl(path: string): string;
  /**
   * The reference of the attempt this request's browser is waiting on with
   * this driver: the request carries the cookie of a running flow of this
   * tenant whose current hand-over is this driver's. Null otherwise. Lets a
   * driver accept a callback only in the browser that started the attempt
   * (S4), without any handle in the URL.
   */
  attemptOf(req: Request): Promise<string | null>;
  readonly clock: Clock;
}

export interface Driver {
  readonly id: string;
  readonly methods: readonly MethodDescriptor[];
  /** Validates the driver's configuration; throwing means the server refuses to start. */
  configure(cfg: unknown, ctx: DriverContext): Promise<void>;
  routes(r: DriverRouter): void;
  start(flow: FlowHandle, method: string): Promise<Handover>;
  /** Optional: the attempt was abandoned (back, another method, a new try); stop working on it. */
  cancel?(reference: string): void;
}

/** Drivers by id; the server's composition file is the only place that lists them. */
export type DriverRegistry = Map<string, () => Driver>;
