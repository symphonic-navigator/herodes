// SPDX-License-Identifier: MIT
//
// Tenant metadata and JWKS (DAC 4.2), discovered from the issuer by the
// RFC 8414 insertion rule: https://age.example.org/t/acme has its metadata at
// https://age.example.org/.well-known/dac/t/acme. Both are cached for at most
// one hour; an unknown `kid` refetches the JWKS once.

import type { JWK } from 'jose';
import type { JWKSource } from './answer';
import { DacServiceError, DacUsageError } from './errors';
import { type Http, readJson } from './http';

export interface TenantMetadata {
  issuer: string;
  dac_versions: string[];
  jwks_uri: string;
  pushed_request_endpoint: string;
  start_endpoint: string;
  token_endpoint: string;
  lookup_endpoint: string;
  delete_endpoint: string;
}

const ENDPOINTS = [
  'jwks_uri',
  'pushed_request_endpoint',
  'start_endpoint',
  'token_endpoint',
  'lookup_endpoint',
  'delete_endpoint',
] as const;

/** Longest time metadata and keys are cached (DAC 4.2). */
export const CACHE_SECONDS = 3600;
/** Shortest time between two JWKS fetches caused by unknown `kid`s. */
export const REFETCH_COOLDOWN_SECONDS = 60;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Checks the issuer and returns its metadata URL. An issuer is an HTTPS URL
 * without query, fragment or trailing slash; plain HTTP is accepted only for
 * loopback hosts, for local development.
 */
export function metadataUrl(issuer: string): string {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new DacUsageError('issuer must be an absolute URL');
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (
    !secure ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.endsWith('/') ||
    url.href !== issuer
  ) {
    throw new DacUsageError('issuer must look like https://age.example.org/t/<tenant>');
  }
  return `${url.origin}/.well-known/dac${url.pathname}`;
}

function checkMetadata(value: Record<string, unknown>, issuer: string): TenantMetadata {
  const origin = new URL(issuer).origin;
  if (value.issuer !== issuer) throw new DacServiceError('DAC metadata names another issuer');
  if (!Array.isArray(value.dac_versions) || !value.dac_versions.includes('1')) {
    throw new DacServiceError('DAC service does not offer version 1');
  }
  for (const name of ENDPOINTS) {
    const v = value[name];
    // Every endpoint on the issuer's own origin: signed requests and the
    // browser never leave the service the app was configured with.
    let ok = false;
    try {
      ok = typeof v === 'string' && new URL(v).origin === origin;
    } catch {}
    if (!ok) throw new DacServiceError('DAC metadata endpoint outside the issuer origin');
  }
  return value as unknown as TenantMetadata;
}

/** Fetches and caches one tenant's metadata and JWKS. */
export class TenantDirectory implements JWKSource {
  #metadata?: { value: TenantMetadata; at: number };
  #jwks?: { keys: JWK[]; at: number };
  #lastForced = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly issuer: string,
    private readonly http: Http,
    private readonly now: () => number,
  ) {
    metadataUrl(issuer);
  }

  async metadata(): Promise<TenantMetadata> {
    const cached = this.#metadata;
    if (cached && this.now() - cached.at < CACHE_SECONDS) return cached.value;
    const res = await this.http(metadataUrl(this.issuer), { method: 'GET' });
    if (res.status !== 200) throw new DacServiceError('DAC metadata unavailable', res.status);
    const value = checkMetadata(await readJson(res), this.issuer);
    this.#metadata = { value, at: this.now() };
    return value;
  }

  async #fetchJwks(): Promise<JWK[]> {
    const { jwks_uri } = await this.metadata();
    const res = await this.http(jwks_uri, { method: 'GET' });
    if (res.status !== 200) throw new DacServiceError('DAC JWKS unavailable', res.status);
    const body = await readJson(res);
    if (!Array.isArray(body.keys)) throw new DacServiceError('DAC JWKS malformed');
    const keys = (body.keys as unknown[]).filter(
      (k): k is JWK => typeof k === 'object' && k !== null && typeof (k as JWK).kid === 'string',
    );
    this.#jwks = { keys, at: this.now() };
    return keys;
  }

  async key(kid: string): Promise<JWK | undefined> {
    const cached = this.#jwks;
    const fresh = cached && this.now() - cached.at < CACHE_SECONDS;
    const keys = fresh ? cached.keys : await this.#fetchJwks();
    const found = keys.find((k) => k.kid === kid);
    if (found || !fresh) return found;
    // Unknown kid in a cached set: refetch once, but not more than once a minute.
    if (this.now() - this.#lastForced < REFETCH_COOLDOWN_SECONDS) return undefined;
    this.#lastForced = this.now();
    return (await this.#fetchJwks()).find((k) => k.kid === kid);
  }
}
