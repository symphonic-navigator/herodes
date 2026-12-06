// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Yoti's notification signature (spike 1B): no header and no shared secret;
// the JSON body carries `signature`. Remove `signature` and `sequence_number`,
// serialise the rest compactly (key order as received), and verify RSA-PSS
// with SHA-256 and a salt of (signature length − 32 − 2) bytes against
// Yoti's published AVS notification key.
//
// Yoti's code samples differ on whitespace: Python serialises without any
// space between tokens, the JavaScript sample strips every whitespace
// character. Both are tried; either is something only Yoti's key can sign.

export async function importNotificationKey(pem: string): Promise<CryptoKey> {
  const m = pem.match(/-----BEGIN PUBLIC KEY-----([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----/);
  if (!m) throw new TypeError('not a PEM public key');
  const der = Buffer.from((m[1] as string).replace(/\s+/g, ''), 'base64');
  const key = await crypto.subtle.importKey(
    'spki',
    der,
    { name: 'RSA-PSS', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const bits = (key.algorithm as RsaHashedKeyAlgorithm).modulusLength;
  if (bits < 2048) throw new TypeError('notification key too short');
  return key;
}

/** The strings Yoti may have signed for this notification. */
export function signedForms(body: Record<string, unknown>): string[] {
  const { signature: _s, sequence_number: _n, ...rest } = body;
  const compact = JSON.stringify(rest);
  const stripped = compact.replace(/\s/g, '');
  return compact === stripped ? [compact] : [compact, stripped];
}

export async function verifyNotification(key: CryptoKey, body: unknown): Promise<boolean> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  if (typeof b.signature !== 'string' || b.signature.length > 2048) return false;
  const sig = Buffer.from(b.signature, 'base64');
  if (sig.length < 256) return false;
  const params = { name: 'RSA-PSS', saltLength: sig.length - 32 - 2 };
  for (const form of signedForms(b)) {
    try {
      if (await crypto.subtle.verify(params, key, sig, new TextEncoder().encode(form))) return true;
    } catch {
      return false;
    }
  }
  return false;
}
