// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Verification of app-signed DAC messages (DAC 4.1, 5): the header and payload
// against the DAC v1 JSON Schemas of spec/v1, typ, a registered kid, the ES256
// signature with the key registered under it, iss, aud, lifetime, skew, a
// normalised subject, the return URI, and replay of `jti`. Every failure is the
// same InvalidRequest: the caller answers `invalid_request` and nothing else.

import { normaliseSubject } from '@herodes/dac-client';
import { nulJoin, toBase64Url } from '@herodes/formats';
import deleteSchema from '@herodes/spec/v1/schemas/delete.schema.json' with { type: 'json' };
import headerSchema from '@herodes/spec/v1/schemas/header.schema.json' with { type: 'json' };
import lookupSchema from '@herodes/spec/v1/schemas/lookup.schema.json' with { type: 'json' };
import redeemSchema from '@herodes/spec/v1/schemas/redeem.schema.json' with { type: 'json' };
import requestSchema from '@herodes/spec/v1/schemas/request.schema.json' with { type: 'json' };
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import type { Redis } from 'ioredis';
import { compactVerify } from 'jose';
import { emailSubject } from './email.js';
import { InvalidRequest } from './errors.js';
import type { AppRuntime, Tenant } from './tenant.js';

export type MessageKind = 'request' | 'redeem' | 'lookup' | 'delete';

export const TYP: Record<MessageKind, string> = {
  request: 'dac-request+jwt',
  redeem: 'dac-redeem+jwt',
  lookup: 'dac-lookup+jwt',
  delete: 'dac-delete+jwt',
};

export const SKEW_SECONDS = 30;
export const MAX_LIFETIME_SECONDS = 120;
/** A JWS longer than this is refused before any parsing. */
export const MAX_MESSAGE_LENGTH = 8192;

const ajv = new Ajv2020({ strict: true, allErrors: false });
const validators: Record<MessageKind | 'header', ValidateFunction> = {
  header: ajv.compile(headerSchema),
  request: ajv.compile(requestSchema),
  redeem: ajv.compile(redeemSchema),
  lookup: ajv.compile(lookupSchema),
  delete: ajv.compile(deleteSchema),
};

const B64URL = /^[A-Za-z0-9_-]+$/;

export interface AppMessage {
  app: AppRuntime;
  claims: Record<string, unknown> & { iss: string; jti: string; iat: number; exp: number };
}

function decodePart(part: string): Record<string, unknown> {
  if (!B64URL.test(part)) throw new InvalidRequest();
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(part, 'base64url')),
    );
  } catch {
    throw new InvalidRequest();
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new InvalidRequest();
  return value as Record<string, unknown>;
}

/**
 * Normalised, and without control characters: the identifier input separates
 * its parts with 0x00 (spec 4.1), so the derivation refuses them, and a
 * request that could never be derived is refused here, at `par`, `lookup` or
 * `delete`, instead of failing in the middle of a flow (milestone 11 review).
 */
function isNormalised(subject: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[\u0000-\u001f\u007f]/.test(subject)) return false;
  try {
    return normaliseSubject(subject) === subject;
  } catch {
    return false;
  }
}

/**
 * Verifies one app-signed message and remembers its `jti` (DAC 5: a seen `jti`
 * is refused until the message's `exp` has passed). `now` is NumericDate.
 */
export async function verifyAppMessage(
  tenant: Tenant,
  redis: Redis,
  raw: string,
  kind: MessageKind,
  now: number,
): Promise<AppMessage> {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_LENGTH) throw new InvalidRequest();
  const parts = raw.split('.');
  if (parts.length !== 3) throw new InvalidRequest();
  const [h = '', p = ''] = parts;
  const header = decodePart(h);
  if (!validators.header(header) || header.typ !== TYP[kind]) throw new InvalidRequest();
  const payload = decodePart(p);
  // DAC issuers are https. The configuration allows plain http only on loopback, for
  // development (as the reference client does); there the schema sees the exact
  // issuer as an https stand-in, and every other check stays as it is.
  const schemaView =
    tenant.issuer.startsWith('http://') && payload.aud === tenant.issuer
      ? { ...payload, aud: 'https://loopback.invalid' }
      : payload;
  if (!validators[kind](schemaView)) throw new InvalidRequest();

  const app = tenant.apps.get(payload.iss as string);
  if (!app) throw new InvalidRequest();
  const key = app.keys.get(header.kid as string);
  if (!key) throw new InvalidRequest();
  try {
    await compactVerify(raw, key, { algorithms: ['ES256'] });
  } catch {
    throw new InvalidRequest();
  }

  const iat = payload.iat as number;
  const exp = payload.exp as number;
  if (payload.aud !== tenant.issuer) throw new InvalidRequest();
  if (exp - iat > MAX_LIFETIME_SECONDS || exp < iat) throw new InvalidRequest();
  if (iat > now + SKEW_SECONDS) throw new InvalidRequest();
  if (exp <= now - SKEW_SECONDS) throw new InvalidRequest();
  if (typeof payload.subject === 'string' && !isNormalised(payload.subject)) {
    throw new InvalidRequest();
  }
  if (kind === 'request') {
    if (!app.config.returnUris.includes(payload.return_uri as string)) throw new InvalidRequest();
    if (
      payload.profile !== undefined &&
      !Object.hasOwn(app.config.profiles, payload.profile as string)
    ) {
      throw new InvalidRequest();
    }
    // The service sends a code to it, so it must be one plain address (spec 5.2).
    if (payload.confirm_email !== undefined && !emailSubject(payload.confirm_email)) {
      throw new InvalidRequest();
    }
  }

  // Replay last, so a refused message never uses up its jti.
  const replayKey = `${tenant.prefix}jti:${toBase64Url(
    hmac(sha256, tenant.redisKey, nulJoin('herodes/v1/jti', app.id, payload.jti as string)),
  )}`;
  const ttlMs = (exp + SKEW_SECONDS - now) * 1000;
  const fresh = await redis.set(replayKey, '1', 'PX', Math.max(ttlMs, 1000), 'NX');
  if (fresh !== 'OK') throw new InvalidRequest();

  return { app, claims: payload as AppMessage['claims'] };
}
