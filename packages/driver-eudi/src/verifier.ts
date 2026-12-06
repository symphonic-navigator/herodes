// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The client of the verifier sidecar's internal API (spec 6.4; spike 1A,
// docs/findings/eu-verifier-zkp.md):
//
//   POST /ui/presentations               start a transaction with our DCQL query and nonce
//   GET  /ui/presentations/{tx}          the wallet response; `response_code` for same-device
//
// The sidecar checks everything cryptographic before it accepts a wallet
// response: the issuer's signature and trust, the device signature over the
// session transcript, and so the nonce and the audience (our client id).
// A response that fails any of it is refused at the sidecar and never
// becomes readable here (S4). This module then reads one boolean out of the
// accepted response and drops the rest: its return type admits nothing else.

import { CborTag, type CborValue, decodeCbor } from './cbor.js';
import { ATTESTATION, CLAIM, CREDENTIAL_ID, dcqlQuery, type EudiMethod } from './dcql.js';
import { assertEnforcing } from './trust.js';

export interface VerifierConfig {
  /** Base URL of the sidecar's internal API, e.g. `http://verifier:8080`. */
  url: string;
  /** Per request; the sidecar answers quickly or not at all. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface PresentationRequest {
  method: EudiMethod;
  /** Fresh per transaction, 32 random bytes in base64url. */
  nonce: string;
  /** URI scheme of the link the wallet opens, e.g. `openid4vp`. */
  scheme: string;
  /**
   * Same-device only: where the sidecar sends the wallet after the
   * presentation. Must contain `{RESPONSE_CODE}`; the result can then only be
   * read with that code (S4). Cross-device transactions have none and are polled.
   */
  redirectTemplate?: string;
}

export interface Presentation {
  /** The sidecar's transaction id. Never leaves the driver. */
  transactionId: string;
  /** `<scheme>://?client_id=…&request_uri=…`: the deep link, and the QR code's content. */
  link: string;
}

export type PresentationResult = 'adult' | 'not_adult' | 'pending' | 'failed';

/** Thrown when the sidecar cannot be reached or answers out of contract; the caller may retry. */
export class VerifierUnavailable extends Error {
  override name = 'VerifierUnavailable';
}

const TX = /^[A-Za-z0-9_-]{1,256}$/;
const SCHEME = /^[a-z][a-z0-9+.-]{0,31}$/;

export function newNonce(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}

function base(cfg: VerifierConfig): string {
  return cfg.url.replace(/\/+$/, '');
}

async function call(cfg: VerifierConfig, path: string, init: RequestInit = {}): Promise<Response> {
  const f = cfg.fetch ?? fetch;
  try {
    return await f(`${base(cfg)}${path}`, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(cfg.timeoutMs ?? 10_000),
    });
  } catch {
    throw new VerifierUnavailable('verifier unreachable');
  }
}

function isRequestUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1024) return false;
  try {
    const u = new URL(value);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

/** Starts one transaction at the sidecar. */
export async function createPresentation(
  cfg: VerifierConfig,
  req: PresentationRequest,
): Promise<Presentation> {
  if (!SCHEME.test(req.scheme)) throw new TypeError('invalid link scheme');
  if (req.redirectTemplate !== undefined && !req.redirectTemplate.includes('{RESPONSE_CODE}')) {
    throw new TypeError('invalid redirect template');
  }
  const body = {
    dcql_query: dcqlQuery(req.method),
    nonce: req.nonce,
    response_mode: 'direct_post',
    jar_mode: 'by_reference',
    request_uri_method: 'get',
    profile: 'openid4vp',
    ...(req.redirectTemplate
      ? { wallet_response_redirect_uri_template: req.redirectTemplate }
      : {}),
  };
  const res = await call(cfg, '/ui/presentations', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status !== 200) {
    await res.body?.cancel();
    throw new VerifierUnavailable('verifier refused the transaction');
  }
  let json: Record<string, unknown>;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new VerifierUnavailable('verifier answer is not json');
  }
  const tx = json.transaction_id;
  const clientId = json.client_id;
  const requestUri = json.request_uri;
  if (
    typeof tx !== 'string' ||
    !TX.test(tx) ||
    typeof clientId !== 'string' ||
    clientId === '' ||
    clientId.length > 512 ||
    !isRequestUri(requestUri) ||
    (json.request_uri_method !== undefined && json.request_uri_method !== 'get')
  ) {
    throw new VerifierUnavailable('verifier answer out of contract');
  }
  const link = `${req.scheme}://?client_id=${encodeURIComponent(clientId)}&request_uri=${encodeURIComponent(requestUri)}`;
  return { transactionId: tx, link };
}

function get(map: CborValue, key: string): CborValue {
  return map instanceof Map ? map.get(key) : undefined;
}

/**
 * Reads `age_over_18` from one base64url DeviceResponse (ISO 18013-5 8.3.2.1.2.2):
 * exactly one document of the expected docType, and in its issuer-signed
 * namespace exactly one `age_over_18` element with a boolean value. Every
 * other element the wallet may have added is ignored and dropped with the
 * decoded value when this function returns.
 */
export function ageOver18(deviceResponse: string, method: EudiMethod): boolean | null {
  if (deviceResponse.length > 64 * 1024 || !/^[A-Za-z0-9_-]+$/.test(deviceResponse)) return null;
  let root: CborValue;
  try {
    root = decodeCbor(new Uint8Array(Buffer.from(deviceResponse, 'base64url')));
  } catch {
    return null;
  }
  const status = get(root, 'status');
  if (status !== undefined && status !== 0) return null;
  const docs = get(root, 'documents');
  if (!Array.isArray(docs) || docs.length !== 1) return null;
  const doc = docs[0] as CborValue;
  const { docType, namespace } = ATTESTATION[method];
  if (get(doc, 'docType') !== docType) return null;
  const items = get(get(get(doc, 'issuerSigned'), 'nameSpaces'), namespace);
  if (!Array.isArray(items)) return null;
  let found: boolean | null = null;
  for (const wrapped of items) {
    // IssuerSignedItemBytes = #6.24(bstr .cbor IssuerSignedItem)
    if (!(wrapped instanceof CborTag) || wrapped.tag !== 24) return null;
    if (!(wrapped.value instanceof Uint8Array)) return null;
    let element: CborValue;
    try {
      element = decodeCbor(wrapped.value);
    } catch {
      return null;
    }
    if (get(element, 'elementIdentifier') !== CLAIM) continue;
    const value = get(element, 'elementValue');
    if (typeof value !== 'boolean' || found !== null) return null;
    found = value;
  }
  return found;
}

/**
 * The outcome of a transaction. `pending` while no wallet response was
 * accepted (or, same-device, while `responseCode` does not match);
 * `failed` for an unknown or expired transaction, a wallet error, or a
 * response that does not hold exactly the one boolean asked for.
 */
export async function fetchResult(
  cfg: VerifierConfig,
  method: EudiMethod,
  transactionId: string,
  responseCode?: string,
): Promise<PresentationResult> {
  if (!TX.test(transactionId)) return 'failed';
  if (responseCode !== undefined && !/^[A-Za-z0-9_-]{1,512}$/.test(responseCode)) return 'pending';
  const query = responseCode !== undefined ? `?response_code=${responseCode}` : '';
  const res = await call(cfg, `/ui/presentations/${transactionId}${query}`, {
    headers: { accept: 'application/json' },
  });
  if (res.status === 400) {
    await res.body?.cancel();
    return 'pending';
  }
  if (res.status === 404) {
    await res.body?.cancel();
    return 'failed';
  }
  if (res.status !== 200) {
    await res.body?.cancel();
    throw new VerifierUnavailable('verifier answer out of contract');
  }
  let json: Record<string, unknown>;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    return 'failed';
  }
  if (!assertEnforcing(json)) return 'failed';
  if (json.error !== undefined) return 'failed';
  const token = json.vp_token;
  if (typeof token !== 'object' || token === null || Array.isArray(token)) return 'failed';
  const keys = Object.keys(token);
  if (keys.length !== 1 || keys[0] !== CREDENTIAL_ID) return 'failed';
  const presentations = (token as Record<string, unknown>)[CREDENTIAL_ID];
  if (!Array.isArray(presentations) || presentations.length !== 1) return 'failed';
  const p = presentations[0];
  if (typeof p !== 'string') return 'failed';
  const adult = ageOver18(p, method);
  if (adult === null) return 'failed';
  return adult ? 'adult' : 'not_adult';
}
