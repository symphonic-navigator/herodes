// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The flow cookie (spec 3.3): `__Host-f`, a session cookie holding the flow
// secret. `__Host-` pins it to this host and path `/`, Secure.

export const FLOW_COOKIE = '__Host-f';

export function readFlowCookie(header: string | null | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === FLOW_COOKIE) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

export function setFlowCookie(value: string): string {
  return `${FLOW_COOKIE}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/`;
}

export function clearFlowCookie(): string {
  return `${FLOW_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
