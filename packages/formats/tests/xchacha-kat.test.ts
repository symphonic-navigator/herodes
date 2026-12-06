// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Known-answer test for XChaCha20-Poly1305 from draft-irtf-cfrg-xchacha-03,
// appendix A.3.1. The format vectors and the package use the same library
// (@noble/ciphers), so this pins the primitive to an independent source
// (milestone 11 crypto review).

import { describe, expect, test } from 'bun:test';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

const hex = (s: string) => Uint8Array.from(Buffer.from(s.replace(/\s+/g, ''), 'hex'));

const KEY = hex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
const NONCE = hex('404142434445464748494a4b4c4d4e4f5051525354555657');
const AAD = hex('50515253c0c1c2c3c4c5c6c7');
const PLAINTEXT = new TextEncoder().encode(
  "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
);
const CIPHERTEXT = hex(`
  bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb
  731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b452
  2f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9
  21f9664c97637da9768812f615c68b13b52e`);
const TAG = hex('c0875924c1c7987947deafd8780acf49');

describe('XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha-03 A.3.1)', () => {
  test('seals to the published ciphertext and tag', () => {
    const sealed = xchacha20poly1305(KEY, NONCE, AAD).encrypt(PLAINTEXT);
    expect(Buffer.from(sealed).toString('hex')).toBe(
      Buffer.concat([CIPHERTEXT, TAG]).toString('hex'),
    );
  });

  test('opens it, and refuses a changed tag or AAD', () => {
    const sealed = new Uint8Array([...CIPHERTEXT, ...TAG]);
    expect(new TextDecoder().decode(xchacha20poly1305(KEY, NONCE, AAD).decrypt(sealed))).toBe(
      new TextDecoder().decode(PLAINTEXT),
    );
    const bad = sealed.slice();
    bad[bad.length - 1] = (bad[bad.length - 1] as number) ^ 1;
    expect(() => xchacha20poly1305(KEY, NONCE, AAD).decrypt(bad)).toThrow();
    expect(() => xchacha20poly1305(KEY, NONCE, hex('50')).decrypt(sealed)).toThrow();
  });
});
