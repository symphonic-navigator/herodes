// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The flow cookie's name (spec 3.3), shared by the server, which sets it, and
// the core, which reads it for driver callbacks (DriverContext.attemptOf).

export const FLOW_COOKIE = '__Host-f';

/** The value of one cookie from a Cookie header, or null. */
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}
