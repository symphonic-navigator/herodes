// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import { dayAfter, needsRefresh, recordExpiry } from '../src/index.js';
import { loadVectors } from './vectors.js';

const V = loadVectors('expiry.json');
const DAY_MS = 86_400_000;

describe('vectors', () => {
  for (const c of V.cases) {
    test(c.name, () => {
      const x = recordExpiry(c.content, c.opts);
      expect(x.toISOString()).toBe(c.x);
    });
  }
});

describe('expiry', () => {
  test('always a UTC midnight, strictly after the deciding instant', () => {
    for (const t of [0, 1, 86_399, 86_400, 1_796_558_400, 1_796_515_200]) {
      const x = dayAfter(t);
      expect(x.getTime() % DAY_MS).toBe(0);
      expect(x.getTime()).toBeGreaterThan(t * 1000);
      expect(x.getTime() - t * 1000).toBeLessThanOrEqual(DAY_MS);
    }
  });

  test('exactly midnight gives the next midnight (Review Focus 5)', () => {
    expect(dayAfter(1_796_515_200).toISOString()).toBe('2026-12-07T00:00:00.000Z');
  });

  test('invalid periods throw', () => {
    const c = { k: 'c', th: 18, at: 0, m: 'mock:ok', a: 'declared', p: 'x' } as const;
    expect(() => recordExpiry(c, { reverifyDays: 0, inactivityDays: 730, lastUse: 0 })).toThrow();
    expect(() => recordExpiry(c, { reverifyDays: null, inactivityDays: -1, lastUse: 0 })).toThrow();
    expect(() => recordExpiry(c, { reverifyDays: 1.5, inactivityDays: 730, lastUse: 0 })).toThrow();
  });
});

describe('needsRefresh', () => {
  const stored = new Date('2027-01-01T00:00:00Z');
  test('only when the new expiry is more than 30 days later', () => {
    expect(needsRefresh(stored, new Date(stored.getTime() + 30 * DAY_MS))).toBe(false);
    expect(needsRefresh(stored, new Date(stored.getTime() + 31 * DAY_MS))).toBe(true);
    expect(needsRefresh(stored, new Date(stored.getTime() - 40 * DAY_MS))).toBe(false);
  });
});
