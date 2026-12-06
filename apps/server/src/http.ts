// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Response primitives shared by every route.

const NOT_FOUND_BODY = 'Not Found\n';

/** The one 404 for unknown paths. Its bytes never depend on the request. */
export function notFound(): Response {
  return new Response(NOT_FOUND_BODY, {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** A plain-text answer that is never cached. */
export function text(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

const API_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

/** A JSON answer of the DAC API. */
export function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...API_HEADERS },
  });
}

/** DAC 5.1: every refusal is these bytes, whatever the reason. */
export function invalidRequest(): Response {
  return json({ error: 'invalid_request' }, 400);
}

/** The derivation semaphore is full (spec 4.2). */
export function busy(): Response {
  return json({ error: 'temporarily_unavailable' }, 503);
}

/** A signed answer (DAC 5.4, 5.5). */
export function jwt(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/jwt', ...API_HEADERS },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: API_HEADERS });
}

const MAX_FORM_BYTES = 16 * 1024;

/**
 * Reads an `application/x-www-form-urlencoded` body. Null for any other
 * content type or an oversized body.
 */
export async function formBody(req: Request): Promise<URLSearchParams | null> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return null;
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_FORM_BYTES) return null;
  let text: string;
  try {
    text = await req.text();
  } catch {
    return null;
  }
  if (text.length > MAX_FORM_BYTES) return null;
  return new URLSearchParams(text);
}

/** One field of a form body; null when it is missing or repeated. */
export function fieldOf(body: URLSearchParams | null, field: string): string | null {
  const values = body?.getAll(field) ?? [];
  return values.length === 1 ? (values[0] as string) : null;
}

/**
 * Reads one field of an `application/x-www-form-urlencoded` body. Null for any
 * other content type, an oversized body, or a field that is missing or repeated.
 */
export async function formField(req: Request, field: string): Promise<string | null> {
  return fieldOf(await formBody(req), field);
}
