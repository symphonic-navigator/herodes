// SPDX-License-Identifier: MIT
//
// The one way this client talks to a DAC service: no redirects followed (a
// signed message is never sent anywhere but the endpoint the metadata names),
// a timeout, and a size limit on what is read back.

import { DacServiceError } from './errors';

export type Http = (url: string, init: RequestInit) => Promise<Response>;

const MAX_BODY_BYTES = 64 * 1024;

export function makeHttp(fetchImpl: typeof fetch, timeoutMs: number): Http {
  return async (url, init) => {
    try {
      return await fetchImpl(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new DacServiceError('DAC service unreachable');
    }
  };
}

export async function readText(res: Response): Promise<string> {
  // Counts while streaming and stops at the limit, so an oversized body is never held whole.
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new DacServiceError('DAC service response too large', res.status);
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof DacServiceError) throw e;
    throw new DacServiceError('DAC service response unreadable', res.status);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await readText(res);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new DacServiceError('DAC service response is not JSON', res.status);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DacServiceError('DAC service response is not a JSON object', res.status);
  }
  return value as Record<string, unknown>;
}

/** Turns a non-success status into the error the contract names (DAC 5.1). */
export async function refusal(res: Response): Promise<DacServiceError> {
  if (res.status === 400 || res.status === 429) {
    const body = await readJson(res).catch(() => ({}) as Record<string, unknown>);
    const error =
      body.error === 'invalid_request' || body.error === 'slow_down' ? body.error : undefined;
    return new DacServiceError(
      res.status === 429 ? 'DAC service asks to slow down' : 'DAC service refused the request',
      res.status,
      error,
    );
  }
  return new DacServiceError('unexpected DAC service response', res.status);
}
