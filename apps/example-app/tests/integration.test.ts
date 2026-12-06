// SPDX-License-Identifier: MIT
//
// The five sign-in cases of docs/integration.md section 3 (brief 3.1), each
// with the inputs and results the document shows.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { subjectFor } from '@herodes/dac-client';

const doc = readFileSync(join(import.meta.dir, '../../../docs/integration.md'), 'utf8');

describe('docs/integration.md: the five sign-in cases', () => {
  test('the document names each case this file tests', () => {
    for (const heading of [
      '### Case 1: email with code, or password with a confirmed address',
      '### Case 2: Google',
      '### Case 3: Discord',
      '### Case 4: GitHub',
      '### Case 5: passkey or sign-in token only',
    ]) {
      expect(doc).toContain(heading);
    }
  });

  test('Case 1: email with code, or password with a confirmed address', () => {
    expect(subjectFor.email(' Ana@Example.ORG ')).toBe('email:ana@example.org');
  });

  test('Case 2: Google', () => {
    expect(subjectFor.google({ email: 'Ana.Lima@gmail.com' })).toBe('email:ana.lima@gmail.com');
    // No removal of dots or +tags.
    expect(subjectFor.google({ email: 'analima@gmail.com' })).not.toBe(
      subjectFor.google({ email: 'Ana.Lima@gmail.com' }),
    );
  });

  test('Case 3: Discord', () => {
    const id = '80351110224678912';
    expect(subjectFor.discord({ id, email: 'ana@example.org', verified: true })).toBe(
      'email:ana@example.org',
    );
    expect(subjectFor.discord({ id, email: 'ana@example.org', verified: false })).toBe(
      `discord:${id}`,
    );
    expect(subjectFor.discord({ id, verified: false })).toBe(`discord:${id}`);
  });

  test('Case 4: GitHub', () => {
    expect(
      subjectFor.github({ id: 583231, primaryEmail: { email: 'Ana@Example.org', verified: true } }),
    ).toBe('email:ana@example.org');
    expect(
      subjectFor.github({
        id: 583231,
        primaryEmail: { email: 'ana@example.org', verified: false },
      }),
    ).toBe('github:583231');
    expect(subjectFor.github({ id: 583231 })).toBe('github:583231');
  });

  test('Case 5: passkey or sign-in token only', () => {
    expect(subjectFor.account('AbC-123')).toBe('account:AbC-123');
  });
});
