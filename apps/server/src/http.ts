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
