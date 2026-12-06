// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 6.2: the pieces of email confirmation (spec 5.2, S1).

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codeMail, emailSubject, newEmailCode, sameCode, typedCode } from '../src/email.js';

describe('email codes', () => {
  test('six digits, uniform enough over many draws', () => {
    const firstDigits = new Map<string, number>();
    for (let i = 0; i < 20_000; i++) {
      const c = newEmailCode();
      expect(c).toMatch(/^[0-9]{6}$/);
      firstDigits.set(c[0] as string, (firstDigits.get(c[0] as string) ?? 0) + 1);
    }
    expect(firstDigits.size).toBe(10);
    for (const n of firstDigits.values()) expect(n).toBeGreaterThan(1600);
  });

  test('typed codes: spaces and dashes are ignored, anything else is refused', () => {
    expect(typedCode('123456')).toBe('123456');
    expect(typedCode(' 123 456 ')).toBe('123456');
    expect(typedCode('123-456')).toBe('123456');
    for (const bad of ['12345', '1234567', '12345a', '', null, 123456, '１２３４５６']) {
      expect(typedCode(bad)).toBeNull();
    }
  });

  test('comparison is constant-time (timingSafeEqual) and exact', () => {
    expect(sameCode('123456', '123456')).toBe(true);
    expect(sameCode('123456', '123457')).toBe(false);
    expect(sameCode('123456', '12345')).toBe(false);
    const src = readFileSync(join(import.meta.dir, '../src/email.ts'), 'utf8');
    expect(src).toContain('timingSafeEqual(a, b)');
  });
});

describe('addresses', () => {
  test('one plain address becomes a normalised email subject', () => {
    expect(emailSubject(' Person@Example.ORG ')).toBe('email:person@example.org');
    expect(emailSubject('ÄRGER@example.org')).toBe('email:ärger@example.org');
    expect(emailSubject('a.b+tag@sub.example.org')).toBe('email:a.b+tag@sub.example.org');
  });

  test('lists, display names, control characters and oversized addresses are refused', () => {
    for (const bad of [
      'a@b.org, c@d.org',
      'a@b.org;c@d.org',
      '"x" <a@b.org>',
      'a@b.org\nBcc: c@d.org',
      'a@@b.org',
      'a@b',
      '@b.org',
      `${'x'.repeat(310)}@example.org`,
      42,
    ]) {
      expect(emailSubject(bad)).toBeNull();
    }
  });
});

describe('the code mail', () => {
  test('plain text with product, code and operator; no link, not the service name', () => {
    const m = codeMail('Acme Shop', 'Acme Ltd', '042817');
    expect(m.subject).toBe('Your code for Acme Shop');
    expect(m.text).toContain('042817');
    expect(m.text).toContain('Acme Shop');
    expect(m.text).toContain('Acme Ltd');
    expect(m.text).toContain('valid for 10 minutes');
    expect(`${m.subject}${m.text}`).not.toMatch(/https?:|www\.|<|herodes/i);
  });
});
