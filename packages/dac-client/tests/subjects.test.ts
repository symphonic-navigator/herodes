// SPDX-License-Identifier: MIT
//
// Subjects (DAC 3) against the shared vectors in spec/v1/vectors/subjects.json,
// and the named sign-in cases of the brief (3.1): Google, Discord, GitHub,
// email with code or password, passkey or token only.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DacSubjectError, normaliseSubject, subjectFor } from '../src/index';

const vectors = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../spec/v1/vectors/subjects.json'), 'utf8'),
) as Array<{ input: string; normalised: string | null; note: string }>;

describe('normaliseSubject (shared vectors)', () => {
  for (const v of vectors) {
    test(v.note, () => {
      if (v.normalised === null) {
        expect(() => normaliseSubject(v.input)).toThrow(DacSubjectError);
        return;
      }
      expect(normaliseSubject(v.input)).toBe(v.normalised);
      // Idempotent: a normalised subject normalises to itself.
      expect(normaliseSubject(v.normalised)).toBe(v.normalised);
    });
  }

  test('the error says nothing about the subject', () => {
    try {
      normaliseSubject('email:');
      throw new Error('no throw');
    } catch (e) {
      expect(e).toBeInstanceOf(DacSubjectError);
      expect((e as Error).message).not.toContain('email');
    }
  });

  test('rejects non-strings', () => {
    expect(() => normaliseSubject(42 as unknown as string)).toThrow(DacSubjectError);
  });
});

describe('subjectFor', () => {
  test('email with code or password: the confirmed address', () => {
    expect(subjectFor.email(' Ana@Example.ORG ')).toBe('email:ana@example.org');
  });

  test('Google: always email, the provider has confirmed it', () => {
    expect(subjectFor.google({ email: 'Ana@Gmail.com' })).toBe('email:ana@gmail.com');
  });

  test('Discord: email only when verified', () => {
    expect(
      subjectFor.discord({ id: '80351110224678912', email: 'Ana@Example.org', verified: true }),
    ).toBe('email:ana@example.org');
    expect(
      subjectFor.discord({ id: '80351110224678912', email: 'ana@example.org', verified: false }),
    ).toBe('discord:80351110224678912');
    expect(subjectFor.discord({ id: '80351110224678912', verified: true })).toBe(
      'discord:80351110224678912',
    );
    expect(subjectFor.discord({ id: '80351110224678912', email: null, verified: true })).toBe(
      'discord:80351110224678912',
    );
  });

  test('GitHub: a verified primary email, otherwise the user id', () => {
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
    expect(subjectFor.github({ id: '583231', primaryEmail: null })).toBe('github:583231');
  });

  test('passkey or token only: the account id, byte for byte', () => {
    expect(subjectFor.account('AbC-123')).toBe('account:AbC-123');
  });

  test('provider ids are not trimmed into something else', () => {
    expect(() => subjectFor.discord({ id: '', verified: false })).toThrow(DacSubjectError);
    expect(() => subjectFor.github({ id: 1.5 })).toThrow(DacSubjectError);
    expect(() => subjectFor.account('')).toThrow(DacSubjectError);
    expect(() => subjectFor.email('')).toThrow(DacSubjectError);
  });
});
