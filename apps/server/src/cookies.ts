// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The flow cookie (spec 3.3): `__Host-f`, a session cookie holding the flow
// secret. `__Host-` pins it to this host and path `/`, Secure.

import { FLOW_COOKIE } from '@herodes/core';

export { FLOW_COOKIE };
/** The deletion page's own cookie (spec 5.7), so a deletion never touches a running flow. */
export const DELETE_COOKIE = '__Host-d';

function readCookie(name: string, header: string | null | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

export function readFlowCookie(header: string | null | undefined): string | null {
  return readCookie(FLOW_COOKIE, header);
}

export function setFlowCookie(value: string, name = FLOW_COOKIE): string {
  return `${name}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/`;
}

export function clearFlowCookie(name = FLOW_COOKIE): string {
  return `${name}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function readDeleteCookie(header: string | null | undefined): string | null {
  return readCookie(DELETE_COOKIE, header);
}
