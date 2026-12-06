// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The driver API admits no evidence (spec 6.3): `report` takes a reference and
// one of three outcome strings, by type and at run time.

import { describe, expect, test } from 'bun:test';
import { type DriverContext, isOutcome, OUTCOMES } from '../src/index.js';

describe('driver API', () => {
  test('report accepts only the three outcomes (types)', () => {
    const calls: unknown[] = [];
    const ctx: DriverContext = {
      tenant: 'acme',
      clock: { now: () => 0 },
      publicUrl: (p) => p,
      attemptOf: async () => null,
      report: async (_ref, outcome) => {
        calls.push(outcome);
      },
    };
    ctx.report('r', 'adult');
    ctx.report('r', 'not_adult');
    ctx.report('r', 'failed');
    // @ts-expect-error evidence cannot be passed
    ctx.report('r', { dateOfBirth: '2000-01-01' });
    // @ts-expect-error nor an age
    ctx.report('r', 42);
    // @ts-expect-error nor a fourth outcome
    ctx.report('r', 'adult_with_document');
    // @ts-expect-error nor extra arguments
    ctx.report('r', 'adult', { document: 'x' });
    expect(calls.length).toBe(7);
  });

  test('isOutcome refuses everything else at run time', () => {
    expect(OUTCOMES).toEqual(['adult', 'not_adult', 'failed']);
    for (const o of OUTCOMES) expect(isOutcome(o)).toBe(true);
    for (const v of [{ age: 30 }, 'Adult', '', null, undefined, 18, ['adult']]) {
      expect(isOutcome(v)).toBe(false);
    }
  });
});
