// SPDX-License-Identifier: MIT
//
// An app's ES256 key pair (DAC 4.1). The private JWK goes into the app's
// server-side secrets; the public JWK is registered with the service.

import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { DacUsageError } from './errors';

const KID = /^[A-Za-z0-9._-]{1,64}$/;

export async function generateAppKey(kid: string): Promise<{ privateJwk: JWK; publicJwk: JWK }> {
  if (typeof kid !== 'string' || !KID.test(kid)) {
    throw new DacUsageError('kid must be 1 to 64 characters of [A-Za-z0-9._-]');
  }
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const { kty, crv, x, y, d } = await exportJWK(privateKey);
  const publicJwk: JWK = { kty, crv, x, y, kid, alg: 'ES256', use: 'sig' };
  return { privateJwk: { ...publicJwk, d }, publicJwk };
}
