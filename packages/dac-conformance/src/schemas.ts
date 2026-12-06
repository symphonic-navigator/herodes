// SPDX-License-Identifier: MIT
//
// The DAC v1 JSON Schemas (spec/v1/schemas) as validators. The schemas demand
// https URLs; for a service under test on a loopback http origin (local
// development, as the reference client allows) that origin is read as https
// before validation, and nothing else is relaxed.

import answer from '@herodes/spec/v1/schemas/answer.schema.json' with { type: 'json' };
import del from '@herodes/spec/v1/schemas/delete.schema.json' with { type: 'json' };
import error from '@herodes/spec/v1/schemas/error.schema.json' with { type: 'json' };
import header from '@herodes/spec/v1/schemas/header.schema.json' with { type: 'json' };
import lookup from '@herodes/spec/v1/schemas/lookup.schema.json' with { type: 'json' };
import metadata from '@herodes/spec/v1/schemas/metadata.schema.json' with { type: 'json' };
import parResponse from '@herodes/spec/v1/schemas/par-response.schema.json' with { type: 'json' };
import redeem from '@herodes/spec/v1/schemas/redeem.schema.json' with { type: 'json' };
import request from '@herodes/spec/v1/schemas/request.schema.json' with { type: 'json' };
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';

export type SchemaName =
  | 'answer'
  | 'delete'
  | 'error'
  | 'header'
  | 'lookup'
  | 'metadata'
  | 'par-response'
  | 'redeem'
  | 'request';

const SCHEMAS: Record<SchemaName, object> = {
  answer,
  delete: del,
  error,
  header,
  lookup,
  metadata,
  'par-response': parResponse,
  redeem,
  request,
};

const ajv = new Ajv2020({ strict: true, allErrors: true });
const validators = new Map<SchemaName, ValidateFunction>();

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The loopback http origin of `url`, or null for anything else. */
export function loopbackOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname) ? u.origin : null;
  } catch {
    return null;
  }
}

function relax(value: unknown, origin: string | null): unknown {
  if (!origin) return value;
  if (typeof value === 'string' && value.startsWith(origin)) {
    return `https://loopback.invalid${value.slice(origin.length)}`;
  }
  if (Array.isArray(value)) return value.map((v) => relax(v, origin));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relax(v, origin)]));
  }
  return value;
}

/**
 * Validates `value` against a DAC v1 schema. `loopback` is the service's
 * loopback http origin, if it runs on one. Returns the failing paths, empty
 * when valid; paths name schema locations only, never values.
 */
export function schemaErrors(name: SchemaName, value: unknown, loopback: string | null): string[] {
  let validate = validators.get(name);
  if (!validate) {
    validate = ajv.compile(SCHEMAS[name]);
    validators.set(name, validate);
  }
  if (validate(relax(value, loopback))) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.keyword}`);
}
