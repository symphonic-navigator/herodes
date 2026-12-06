// SPDX-License-Identifier: MIT
//
// The DAC v1 client an app runs on its server: start a flow (5.1, 5.2),
// redeem the code (5.4), look up (5.5) and delete (5.7). Every message is
// signed here; nothing in this module may run in a browser (DAC 3, 9.1).

import type { JWK } from 'jose';
import { type DacResult, verifyAnswer } from './answer';
import { TenantDirectory } from './discovery';
import { DacServiceError, DacUsageError } from './errors';
import { makeHttp, readJson, readText, refusal } from './http';
import type { JtiStore } from './jti';
import { checkAppId, importAppKey, type MessageKind, type Signer, signMessage } from './sign';
import { normaliseSubject } from './subjects';

export interface DacClientOptions {
  /** The tenant's issuer, e.g. https://age.example.org/t/acme. */
  issuer: string;
  /** The app_id the operator registered for this app. */
  appId: string;
  /** The app's private ES256 key; its public part is registered with the service. */
  privateJwk: JWK;
  /** The `kid` the public key is registered under. */
  kid: string;
  /** Remembers answer `jti`s; shared between instances when the app runs several. */
  jtiStore: JtiStore;
  /** Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** NumericDate seconds; defaults to the system clock. */
  now?: () => number;
  /** Per request; default 10 000 ms. */
  timeoutMs?: number;
}

export type BlockingVariant = 'malicious_compliance' | 'restricted';

export interface StartFlowParams {
  /** Exactly one of the app's registered return URIs. */
  returnUri: string;
  /** 16 to 256 printable ASCII characters; store it with the browser session. */
  state: string;
  /** A subject the app vouches for (DAC 3). Normalised here. */
  subject?: string;
  /** An address the app knows but has not confirmed; the service confirms it. */
  confirmEmail?: string;
  /** One of the app's profiles; default: the app's default profile. */
  profile?: string;
  /** Overrides the app's configured blocking page for this flow. */
  blockingVariant?: BlockingVariant;
}

export interface DacClient {
  /**
   * Pushes a signed request and returns where to send the browser (with a
   * 303). Store `requestJti` and `state` with the browser session.
   */
  startFlow(p: StartFlowParams): Promise<{ redirectUrl: string; requestJti: string }>;
  /** Redeems the `code` the browser came back with and verifies the answer. */
  redeem(code: string, expect: { requestJti: string; state: string }): Promise<DacResult>;
  /** Asks whether a subject is confirmed, server to server. */
  lookup(subject: string): Promise<DacResult>;
  /** Deletes what the service stores under a subject for this app's tenant. */
  delete(subject: string): Promise<void>;
}

const STATE = /^[\x20-\x7E]{16,256}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;

function checkFlowParams(p: StartFlowParams): Record<string, unknown> {
  if (p.subject !== undefined && p.confirmEmail !== undefined) {
    throw new DacUsageError('subject and confirmEmail are mutually exclusive');
  }
  if (typeof p.returnUri !== 'string' || p.returnUri === '') {
    throw new DacUsageError('returnUri is required');
  }
  if (typeof p.state !== 'string' || !STATE.test(p.state)) {
    throw new DacUsageError('state must be 16 to 256 printable ASCII characters');
  }
  const claims: Record<string, unknown> = { return_uri: p.returnUri, state: p.state };
  if (p.subject !== undefined) claims.subject = normaliseSubject(p.subject);
  if (p.confirmEmail !== undefined) {
    if (typeof p.confirmEmail !== 'string' || p.confirmEmail.trim() === '') {
      throw new DacUsageError('confirmEmail must be an address');
    }
    claims.confirm_email = p.confirmEmail.trim();
  }
  if (p.profile !== undefined) {
    if (typeof p.profile !== 'string' || p.profile === '') {
      throw new DacUsageError('profile must be a profile name');
    }
    claims.profile = p.profile;
  }
  if (p.blockingVariant !== undefined) {
    if (p.blockingVariant !== 'malicious_compliance' && p.blockingVariant !== 'restricted') {
      throw new DacUsageError('blockingVariant must be malicious_compliance or restricted');
    }
    claims.blocking_variant = p.blockingVariant;
  }
  return claims;
}

/** Creates a client for one app at one tenant. */
export function createDacClient(o: DacClientOptions): DacClient {
  checkAppId(o.appId);
  if (typeof o.kid !== 'string' || o.kid === '') throw new DacUsageError('kid is required');
  if (!o.jtiStore) throw new DacUsageError('jtiStore is required');
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const http = makeHttp(o.fetch ?? globalThis.fetch, o.timeoutMs ?? 10_000);
  const directory = new TenantDirectory(o.issuer, http, now);
  const keyPromise = importAppKey(o.privateJwk);
  // Keeps an unawaited rejection from surfacing before the first call awaits it.
  keyPromise.catch(() => {});

  let signer: Signer | undefined;
  const sign = async (kind: MessageKind, claims: Record<string, unknown>) => {
    signer ??= { appId: o.appId, audience: o.issuer, kid: o.kid, key: await keyPromise };
    return signMessage(signer, kind, claims, now());
  };

  const post = (url: string, field: string, jws: string) =>
    http(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ [field]: jws }).toString(),
    });

  const answerFrom = async (res: Response): Promise<string> => {
    if (res.status !== 200) throw await refusal(res);
    const type = res.headers.get('content-type') ?? '';
    if (type.split(';')[0]?.trim().toLowerCase() !== 'application/jwt') {
      throw new DacServiceError('DAC answer is not application/jwt', res.status);
    }
    return (await readText(res)).trim();
  };

  return {
    async startFlow(p) {
      const claims = checkFlowParams(p);
      const meta = await directory.metadata();
      const { jws, jti } = await sign('request', claims);
      const res = await post(meta.pushed_request_endpoint, 'request', jws);
      if (res.status !== 201) throw await refusal(res);
      const body = await readJson(res);
      if (typeof body.request_uri !== 'string' || body.request_uri === '') {
        throw new DacServiceError('DAC pushed request response malformed', res.status);
      }
      const url = new URL(meta.start_endpoint);
      url.searchParams.set('request_uri', body.request_uri);
      return { redirectUrl: url.toString(), requestJti: jti };
    },

    async redeem(code, expect) {
      if (typeof code !== 'string' || !CODE.test(code)) {
        throw new DacUsageError('code must be 43 characters of base64url');
      }
      if (typeof expect?.requestJti !== 'string' || !JTI.test(expect.requestJti)) {
        throw new DacUsageError('the stored requestJti is missing');
      }
      if (typeof expect.state !== 'string' || !STATE.test(expect.state)) {
        throw new DacUsageError('the stored state is missing');
      }
      const meta = await directory.metadata();
      const { jws } = await sign('redeem', { code });
      const answer = await answerFrom(await post(meta.token_endpoint, 'assertion', jws));
      return verifyAnswer(
        answer,
        { issuer: o.issuer, appId: o.appId, req: expect.requestJti, state: expect.state },
        directory,
        o.jtiStore,
        now(),
      );
    },

    async lookup(subject) {
      const claims = { subject: normaliseSubject(subject) };
      const meta = await directory.metadata();
      const { jws, jti } = await sign('lookup', claims);
      const answer = await answerFrom(await post(meta.lookup_endpoint, 'request', jws));
      return verifyAnswer(
        answer,
        { issuer: o.issuer, appId: o.appId, req: jti },
        directory,
        o.jtiStore,
        now(),
      );
    },

    async delete(subject) {
      const claims = { subject: normaliseSubject(subject) };
      const meta = await directory.metadata();
      const { jws } = await sign('delete', claims);
      const res = await post(meta.delete_endpoint, 'request', jws);
      if (res.status !== 204) throw await refusal(res);
    },
  };
}
