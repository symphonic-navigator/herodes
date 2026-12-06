// SPDX-License-Identifier: MIT
//
// Answer verification (DAC 5.6, 9.4) against spec/v1/vectors/answers.json,
// replay, and the skew boundary.

import { describe, expect, test } from 'bun:test';
import { DacAnswerError, MemoryJtiStore, staticJwks, verifyAnswer } from '../src/index';
import { answerVectors, keys, signAnswer } from './fixtures';

const jwks = staticJwks(keys.service.jwks);
const NOW = keys.now;
const FLOW = {
  issuer: keys.issuer,
  appId: keys.app.app_id,
  req: 'Zk2hN1Q0b3p1m8xYq4cT1g',
  state: 'c5d1f2e7a9b4c3d2e1f0a9b8',
};

async function reasonOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof DacAnswerError) return e.reason;
    throw e;
  }
  return 'ok';
}

describe('answers.json vectors', () => {
  for (const v of answerVectors) {
    test(`${v.verdict}: ${v.name}`, async () => {
      const expectation = {
        issuer: v.expect.issuer,
        appId: v.expect.app_id,
        req: v.expect.req,
        ...(v.expect.state === undefined ? {} : { state: v.expect.state }),
      };
      const run = verifyAnswer(
        v.jws,
        expectation,
        jwks,
        new MemoryJtiStore({ now: () => v.now }),
        v.now,
      );
      if (v.verdict === 'valid') {
        expect(await run).toBe(v.payload.result as 'confirmed' | 'not_confirmed');
      } else {
        expect(await reasonOf(run)).toBe(v.reason);
      }
    });
  }
});

const answer = (over: Record<string, unknown> = {}) => ({
  iss: keys.issuer,
  aud: keys.app.app_id,
  iat: NOW,
  exp: NOW + 300,
  jti: 'kT0w6m3nN0ZgQd5l7d2C7w',
  req: FLOW.req,
  state: FLOW.state,
  result: 'confirmed',
  ...over,
});

describe('verifyAnswer', () => {
  test('a reused jti is rejected as a replay', async () => {
    const store = new MemoryJtiStore({ now: () => NOW });
    const jws = await signAnswer(answer());
    expect(await verifyAnswer(jws, FLOW, jwks, store, NOW)).toBe('confirmed');
    expect(await reasonOf(verifyAnswer(jws, FLOW, jwks, store, NOW))).toBe('replay');
    // A different answer reusing the jti is a replay too.
    const other = await signAnswer(answer({ result: 'not_confirmed' }));
    expect(await reasonOf(verifyAnswer(other, FLOW, jwks, store, NOW))).toBe('replay');
  });

  test('an invalid answer does not burn its jti', async () => {
    const store = new MemoryJtiStore({ now: () => NOW });
    const bad = await signAnswer(answer({ req: 'Xk2hN1Q0b3p1m8xYq4cT1g' }));
    expect(await reasonOf(verifyAnswer(bad, FLOW, jwks, store, NOW))).toBe('req');
    expect(store.size).toBe(0);
  });

  test('skew: expired 29 s ago is accepted, 30 s ago rejected (RFC 7519, DAC 2)', async () => {
    const at = (exp: number) =>
      signAnswer(answer({ iat: exp - 300, exp, jti: `jti-for-exp-${exp}-padding` }));
    const store = new MemoryJtiStore({ now: () => NOW });
    expect(await verifyAnswer(await at(NOW - 29), FLOW, jwks, store, NOW)).toBe('confirmed');
    expect(await reasonOf(verifyAnswer(await at(NOW - 30), FLOW, jwks, store, NOW))).toBe(
      'expired',
    );
    expect(await reasonOf(verifyAnswer(await at(NOW - 31), FLOW, jwks, store, NOW))).toBe(
      'expired',
    );
  });

  test('an answer issued 30 s or 31 s in the future is accepted (DAC 9 asks no iat check)', async () => {
    const store = new MemoryJtiStore({ now: () => NOW });
    for (const d of [30, 31]) {
      const jws = await signAnswer(
        answer({ iat: NOW + d, exp: NOW + d + 300, jti: `future-${d}-abcdefgh` }),
      );
      expect(await verifyAnswer(jws, FLOW, jwks, store, NOW)).toBe('confirmed');
    }
  });

  test('a lookup answer must carry no state', async () => {
    const lookup = { issuer: FLOW.issuer, appId: FLOW.appId, req: FLOW.req };
    const store = new MemoryJtiStore({ now: () => NOW });
    const { state: _, ...noState } = answer();
    expect(await verifyAnswer(await signAnswer(noState), lookup, jwks, store, NOW)).toBe(
      'confirmed',
    );
    expect(
      await reasonOf(
        verifyAnswer(
          await signAnswer(answer({ jti: 'another-jti-abcdef' })),
          lookup,
          jwks,
          store,
          NOW,
        ),
      ),
    ).toBe('state');
  });

  test('header and shape failures', async () => {
    const store = new MemoryJtiStore({ now: () => NOW });
    const ok = await signAnswer(answer());
    expect(await reasonOf(verifyAnswer('a.b', FLOW, jwks, store, NOW))).toBe('malformed');
    expect(await reasonOf(verifyAnswer(`${ok}.x`, FLOW, jwks, store, NOW))).toBe('malformed');
    expect(await reasonOf(verifyAnswer('!!.e30.x', FLOW, jwks, store, NOW))).toBe('malformed');
    expect(
      await reasonOf(
        verifyAnswer(await signAnswer(answer(), { typ: 'JWT' }), FLOW, jwks, store, NOW),
      ),
    ).toBe('typ');
    // The stranger's key under the service kid: signature, not kid.
    const forged = await signAnswer(answer(), { jwk: keys.stranger.private_jwk });
    expect(await reasonOf(verifyAnswer(forged, FLOW, jwks, store, NOW))).toBe('signature');
    // A tampered payload under a valid signature.
    const [h, , s] = ok.split('.');
    const tampered = `${h}.${Buffer.from(JSON.stringify(answer({ result: 'not_confirmed' }))).toString('base64url')}.${s}`;
    expect(await reasonOf(verifyAnswer(tampered, FLOW, jwks, store, NOW))).toBe('signature');
    expect(
      await reasonOf(verifyAnswer(await signAnswer(answer({ iat: '1' })), FLOW, jwks, store, NOW)),
    ).toBe('claim_type');
    expect(store.size).toBe(0);
  });
});

describe('MemoryJtiStore', () => {
  test('remembers until exp + 30 s, then forgets', async () => {
    let now = 1000;
    const store = new MemoryJtiStore({ now: () => now });
    expect(await store.seenBefore('a', 1100)).toBe(false);
    expect(await store.seenBefore('a', 1100)).toBe(true);
    now = 1129;
    expect(await store.seenBefore('a', 1100)).toBe(true);
    now = 1130;
    expect(await store.seenBefore('b', 1500)).toBe(false);
    expect(store.size).toBe(1);
    expect(await store.seenBefore('a', 1100)).toBe(false);
  });
});
