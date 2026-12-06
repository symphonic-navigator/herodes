// SPDX-License-Identifier: MIT
//
// The client against a fake DAC service: signed requests match the schemas,
// the pushed request and start redirect (5.1, 5.2), redemption (5.4) with
// every check of DAC 9.4, lookup (5.5), deletion (5.7), discovery (4.2).

import { describe, expect, test } from 'bun:test';
import {
  createDacClient,
  DacAnswerError,
  type DacClientOptions,
  DacServiceError,
  DacSubjectError,
  DacUsageError,
  MemoryJtiStore,
  metadataUrl,
} from '../src/index';
import {
  appSignatureOk,
  type Call,
  decode,
  discoveryRoutes,
  fakeService,
  jsonResponse,
  jwtResponse,
  keys,
  METADATA,
  ORIGIN,
  schema,
  signAnswer,
} from './fixtures';

const NOW = keys.now;
const RETURN_URI = keys.app.return_uris[0]!;
const STATE = 'c5d1f2e7a9b4c3d2e1f0a9b8';
const CODE = 'q'.repeat(43);
const REQUEST_URI = 'urn:dac:request:4oD8bM2c1Ue0WkZtYp7xGQ';

function client(
  routes: Record<string, (c: Call) => Response | Promise<Response>>,
  over: Partial<DacClientOptions> = {},
) {
  const svc = fakeService({ ...discoveryRoutes(), ...routes });
  let now = NOW;
  clock = () => now;
  const c = createDacClient({
    issuer: keys.issuer,
    appId: keys.app.app_id,
    privateJwk: keys.app.private_jwk,
    kid: keys.app.kid,
    jtiStore: new MemoryJtiStore({ now: () => now }),
    fetch: svc.fetch,
    now: () => now,
    ...over,
  });
  return { c, calls: svc.calls, setNow: (n: number) => (now = n) };
}

const posted = (calls: Call[], url: string) => calls.filter((c) => c.url === url);
const jwsOf = (call: Call | undefined, field: string) => call?.form?.get(field) ?? '';

async function expectSignedMessage(jws: string, kind: string) {
  const { header, payload } = decode(jws);
  expect(schema.header!(header)).toBe(true);
  expect(header).toEqual({ alg: 'ES256', typ: `dac-${kind}+jwt`, kid: keys.app.kid });
  expect(schema[kind]!(payload)).toBe(true);
  expect(payload.iss).toBe(keys.app.app_id);
  expect(payload.aud).toBe(keys.issuer);
  expect(payload.iat).toBe(NOW);
  expect((payload.exp as number) - (payload.iat as number)).toBe(120);
  expect(await appSignatureOk(jws)).toBe(true);
  return payload;
}

// The fake service signs answers at the current client clock.
let clock = () => NOW;
const answerFor = (requestJws: string, over: Record<string, unknown> = {}) => {
  const { payload } = decode(requestJws);
  return {
    iss: keys.issuer,
    aud: keys.app.app_id,
    iat: clock(),
    exp: clock() + 300,
    jti: `answer-${String(payload.jti)}`,
    req: payload.jti,
    ...over,
  };
};

describe('startFlow', () => {
  const par = () => jsonResponse(201, { request_uri: REQUEST_URI, expires_in: 60 });

  test('posts a form-encoded signed request and returns the start redirect', async () => {
    const { c, calls } = client({ [METADATA.pushed_request_endpoint]: par });
    const out = await c.startFlow({
      returnUri: RETURN_URI,
      state: STATE,
      subject: ' GitHub:583231 ',
      profile: 'default',
      blockingVariant: 'restricted',
    });
    expect(out.redirectUrl).toBe(
      `${METADATA.start_endpoint}?request_uri=urn%3Adac%3Arequest%3A4oD8bM2c1Ue0WkZtYp7xGQ`,
    );
    const [call] = posted(calls, METADATA.pushed_request_endpoint);
    expect(call?.method).toBe('POST');
    expect(call?.contentType).toBe('application/x-www-form-urlencoded');
    expect([...(call?.form?.keys() ?? [])]).toEqual(['request']);
    const payload = await expectSignedMessage(jwsOf(call, 'request'), 'request');
    expect(payload).toMatchObject({
      return_uri: RETURN_URI,
      state: STATE,
      subject: 'github:583231',
      profile: 'default',
      blocking_variant: 'restricted',
      jti: out.requestJti,
    });
    expect(payload).not.toHaveProperty('confirm_email');
  });

  test('confirmEmail travels as confirm_email', async () => {
    const { c, calls } = client({ [METADATA.pushed_request_endpoint]: par });
    await c.startFlow({ returnUri: RETURN_URI, state: STATE, confirmEmail: 'ana@example.org' });
    const p = await expectSignedMessage(
      jwsOf(posted(calls, METADATA.pushed_request_endpoint)[0], 'request'),
      'request',
    );
    expect(p.confirm_email).toBe('ana@example.org');
    expect(p).not.toHaveProperty('subject');
  });

  test('subject and confirmEmail together throw before any request', async () => {
    const { c, calls } = client({ [METADATA.pushed_request_endpoint]: par });
    await expect(
      c.startFlow({
        returnUri: RETURN_URI,
        state: STATE,
        subject: 'email:a@example.org',
        confirmEmail: 'a@example.org',
      }),
    ).rejects.toBeInstanceOf(DacUsageError);
    expect(calls).toHaveLength(0);
  });

  test('bad input throws before any request', async () => {
    const { c, calls } = client({ [METADATA.pushed_request_endpoint]: par });
    const base = { returnUri: RETURN_URI, state: STATE };
    await expect(c.startFlow({ ...base, state: 'short' })).rejects.toBeInstanceOf(DacUsageError);
    await expect(c.startFlow({ ...base, state: `${STATE}\n` })).rejects.toBeInstanceOf(
      DacUsageError,
    );
    await expect(c.startFlow({ ...base, returnUri: '' })).rejects.toBeInstanceOf(DacUsageError);
    await expect(c.startFlow({ ...base, subject: 'email:' })).rejects.toBeInstanceOf(
      DacSubjectError,
    );
    await expect(
      c.startFlow({ ...base, blockingVariant: 'nice' as 'restricted' }),
    ).rejects.toBeInstanceOf(DacUsageError);
    expect(calls).toHaveLength(0);
  });

  test('a refusal surfaces as DacServiceError with the contract error', async () => {
    const { c } = client({
      [METADATA.pushed_request_endpoint]: () => jsonResponse(400, { error: 'invalid_request' }),
    });
    const err = await c.startFlow({ returnUri: RETURN_URI, state: STATE }).catch((e) => e);
    expect(err).toBeInstanceOf(DacServiceError);
    expect(err).toMatchObject({ status: 400, error: 'invalid_request' });
    const slow = client({
      [METADATA.pushed_request_endpoint]: () => jsonResponse(429, { error: 'slow_down' }),
    });
    expect(
      await slow.c.startFlow({ returnUri: RETURN_URI, state: STATE }).catch((e) => e),
    ).toMatchObject({
      status: 429,
      error: 'slow_down',
    });
  });

  test('redirects are never followed', async () => {
    const { c, calls } = client({ [METADATA.pushed_request_endpoint]: par });
    await c.startFlow({ returnUri: RETURN_URI, state: STATE });
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.redirect).toBe('error');
  });
});

describe('redeem', () => {
  // A token endpoint that answers what `make` builds from the redemption JWS.
  const redeemWith = (make: (redeemJws: string) => Promise<string>) => {
    let requestJws = '';
    const t = client({
      [METADATA.pushed_request_endpoint]: (call) => {
        requestJws = jwsOf(call, 'request');
        return jsonResponse(201, { request_uri: REQUEST_URI, expires_in: 60 });
      },
      [METADATA.token_endpoint]: async (call) => jwtResponse(await make(jwsOf(call, 'assertion'))),
    });
    return { ...t, request: () => requestJws };
  };

  async function flow(make: (requestJws: string) => Record<string, unknown>) {
    let t: ReturnType<typeof redeemWith>;
    t = redeemWith(async () => signAnswer(make(t.request())));
    const { requestJti } = await t.c.startFlow({ returnUri: RETURN_URI, state: STATE });
    return { ...t, requestJti };
  }

  test('a valid answer gives its result and the redemption is signed', async () => {
    const t = await flow((r) => answerFor(r, { state: STATE, result: 'confirmed' }));
    expect(await t.c.redeem(CODE, { requestJti: t.requestJti, state: STATE })).toBe('confirmed');
    const call = posted(t.calls, METADATA.token_endpoint)[0];
    expect([...(call?.form?.keys() ?? [])]).toEqual(['assertion']);
    const p = await expectSignedMessage(jwsOf(call, 'assertion'), 'redeem');
    expect(p.code).toBe(CODE);
  });

  test('not_confirmed is a result, not an error', async () => {
    const t = await flow((r) => answerFor(r, { state: STATE, result: 'not_confirmed' }));
    expect(await t.c.redeem(CODE, { requestJti: t.requestJti, state: STATE })).toBe(
      'not_confirmed',
    );
  });

  const rejected = async (over: Record<string, unknown>, reason: string) => {
    const t = await flow((r) => answerFor(r, { state: STATE, result: 'confirmed', ...over }));
    const err = await t.c.redeem(CODE, { requestJti: t.requestJti, state: STATE }).catch((e) => e);
    expect(err).toBeInstanceOf(DacAnswerError);
    expect(err.reason).toBe(reason);
  };

  test('wrong req is rejected', () => rejected({ req: 'Xk2hN1Q0b3p1m8xYq4cT1g' }, 'req'));
  test('wrong state is rejected', () => rejected({ state: 'another-state-value-x' }, 'state'));
  test('an extra claim is rejected (M4)', () => rejected({ method: 'eudi' }, 'extra_claim'));
  test('a foreign audience is rejected', () => rejected({ aud: 'forum' }, 'aud'));

  test('a reused answer jti is rejected', async () => {
    const t = await flow((r) =>
      answerFor(r, { state: STATE, result: 'confirmed', jti: 'same-answer-jti-1234' }),
    );
    expect(await t.c.redeem(CODE, { requestJti: t.requestJti, state: STATE })).toBe('confirmed');
    const err = await t.c.redeem(CODE, { requestJti: t.requestJti, state: STATE }).catch((e) => e);
    expect(err).toMatchObject({ reason: 'replay' });
  });

  test('skew: an answer 29 s past exp is accepted, 30 s past is rejected', async () => {
    // The service signed at NOW; the app's clock has moved on.
    const fixed = { state: STATE, result: 'confirmed', iat: NOW, exp: NOW + 300 };
    const t = await flow((r) => answerFor(r, fixed));
    t.setNow(NOW + 300 + 29);
    expect(await t.c.redeem(CODE, { requestJti: t.requestJti, state: STATE })).toBe('confirmed');
    const u = await flow((r) => answerFor(r, fixed));
    u.setNow(NOW + 300 + 30);
    expect(
      await u.c.redeem(CODE, { requestJti: u.requestJti, state: STATE }).catch((e) => e),
    ).toMatchObject({
      reason: 'expired',
    });
  });

  test('a body that is not application/jwt is refused', async () => {
    const { c } = client({
      [METADATA.token_endpoint]: () => jsonResponse(200, { result: 'confirmed' }),
    });
    expect(
      await c.redeem(CODE, { requestJti: 'Zk2hN1Q0b3p1m8xYq4cT1g', state: STATE }).catch((e) => e),
    ).toBeInstanceOf(DacServiceError);
  });

  test('a malformed code or missing stored values throw before any request', async () => {
    const { c, calls } = client({});
    const exp = { requestJti: 'Zk2hN1Q0b3p1m8xYq4cT1g', state: STATE };
    await expect(c.redeem('abc', exp)).rejects.toBeInstanceOf(DacUsageError);
    await expect(c.redeem(`${CODE}=`, exp)).rejects.toBeInstanceOf(DacUsageError);
    await expect(c.redeem(CODE, { ...exp, requestJti: '' })).rejects.toBeInstanceOf(DacUsageError);
    await expect(c.redeem(CODE, { ...exp, state: '' })).rejects.toBeInstanceOf(DacUsageError);
    expect(calls).toHaveLength(0);
  });
});

describe('lookup and delete', () => {
  test('lookup signs a normalised subject and verifies a stateless answer', async () => {
    const { c, calls } = client({
      [METADATA.lookup_endpoint]: async (call) =>
        jwtResponse(await signAnswer(answerFor(jwsOf(call, 'request'), { result: 'confirmed' }))),
    });
    expect(await c.lookup('Email:Ana@Example.ORG')).toBe('confirmed');
    const p = await expectSignedMessage(
      jwsOf(posted(calls, METADATA.lookup_endpoint)[0], 'request'),
      'lookup',
    );
    expect(p.subject).toBe('email:ana@example.org');
  });

  test('a lookup answer with state is rejected', async () => {
    const { c } = client({
      [METADATA.lookup_endpoint]: async (call) =>
        jwtResponse(
          await signAnswer(
            answerFor(jwsOf(call, 'request'), { result: 'confirmed', state: STATE }),
          ),
        ),
    });
    expect(await c.lookup('account:7').catch((e) => e)).toMatchObject({ reason: 'state' });
  });

  test('delete posts a signed request and expects 204', async () => {
    const { c, calls } = client({
      [METADATA.delete_endpoint]: () => new Response(null, { status: 204 }),
    });
    await c.delete('account:AbC');
    const p = await expectSignedMessage(
      jwsOf(posted(calls, METADATA.delete_endpoint)[0], 'request'),
      'delete',
    );
    expect(p.subject).toBe('account:AbC');
    const bad = client({ [METADATA.delete_endpoint]: () => new Response('', { status: 200 }) });
    expect(await bad.c.delete('account:AbC').catch((e) => e)).toBeInstanceOf(DacServiceError);
  });
});

describe('discovery', () => {
  test('metadata URL by the RFC 8414 insertion rule', () => {
    expect(metadataUrl('https://age.example.org/t/acme')).toBe(
      'https://age.example.org/.well-known/dac/t/acme',
    );
    for (const bad of [
      'http://age.example.org/t/acme',
      'https://age.example.org/t/acme/',
      'https://age.example.org/t/acme?x=1',
      'https://AGE.example.org/t/acme',
      'age.example.org/t/acme',
    ]) {
      expect(() => metadataUrl(bad)).toThrow(DacUsageError);
    }
    expect(metadataUrl('http://127.0.0.1:8080/t/acme')).toBe(
      'http://127.0.0.1:8080/.well-known/dac/t/acme',
    );
  });

  const lookupAnswer =
    (kid: string, jwk = keys.service.private_jwk) =>
    async (call: Call) =>
      jwtResponse(
        await signAnswer(answerFor(jwsOf(call, 'request'), { result: 'confirmed' }), { kid, jwk }),
      );

  test('metadata and JWKS are cached for an hour', async () => {
    const t = client({ [METADATA.lookup_endpoint]: lookupAnswer(keys.service.kid) });
    await t.c.lookup('account:1');
    await t.c.lookup('account:2');
    t.setNow(NOW + 3599);
    await t.c.lookup('account:3');
    const fetches = (u: string) => t.calls.filter((c) => c.url === u).length;
    expect(fetches(`${ORIGIN}/.well-known/dac/t/acme`)).toBe(1);
    expect(fetches(METADATA.jwks_uri)).toBe(1);
    t.setNow(NOW + 3600);
    await t.c.lookup('account:4');
    expect(fetches(`${ORIGIN}/.well-known/dac/t/acme`)).toBe(2);
    expect(fetches(METADATA.jwks_uri)).toBe(2);
  });

  test('an unknown kid refetches the JWKS once', async () => {
    // The service starts publishing a second key after the client cached the first set.
    let published = keys.service.jwks;
    const rotated = {
      keys: [...keys.service.jwks.keys, { ...keys.app.jwks.keys[0]!, kid: 'acme-test-2' }],
    };
    let kid = keys.service.kid;
    let jwk = keys.service.private_jwk;
    const svc = fakeService({
      [`${ORIGIN}/.well-known/dac/t/acme`]: () => jsonResponse(200, METADATA),
      [METADATA.jwks_uri]: () => jsonResponse(200, published),
      [METADATA.lookup_endpoint]: async (call) =>
        jwtResponse(
          await signAnswer(answerFor(jwsOf(call, 'request'), { result: 'confirmed' }), {
            kid,
            jwk,
          }),
        ),
    });
    let now = NOW;
    clock = () => now;
    const c = createDacClient({
      issuer: keys.issuer,
      appId: keys.app.app_id,
      privateJwk: keys.app.private_jwk,
      kid: keys.app.kid,
      jtiStore: new MemoryJtiStore({ now: () => now }),
      fetch: svc.fetch,
      now: () => now,
    });
    const jwksFetches = () => svc.calls.filter((x) => x.url === METADATA.jwks_uri).length;
    await c.lookup('account:1');
    expect(jwksFetches()).toBe(1);
    published = rotated;
    kid = 'acme-test-2';
    jwk = keys.app.private_jwk;
    now += 120;
    expect(await c.lookup('account:2')).toBe('confirmed');
    expect(jwksFetches()).toBe(2);
    // A kid nobody publishes: within a minute of the last refetch, no new fetch.
    kid = 'acme-nobody';
    expect(await c.lookup('account:3').catch((e) => e)).toMatchObject({ reason: 'kid' });
    expect(jwksFetches()).toBe(2);
    now += 60;
    expect(await c.lookup('account:4').catch((e) => e)).toMatchObject({ reason: 'kid' });
    expect(jwksFetches()).toBe(3);
  });

  test('metadata for another issuer or with foreign endpoints is refused', async () => {
    for (const meta of [
      { ...METADATA, issuer: 'https://age.example.org/t/other' },
      { ...METADATA, token_endpoint: 'https://evil.example.net/token' },
      { ...METADATA, dac_versions: ['2'] },
    ]) {
      const svc = fakeService({
        [`${ORIGIN}/.well-known/dac/t/acme`]: () => jsonResponse(200, meta),
      });
      const c = createDacClient({
        issuer: keys.issuer,
        appId: keys.app.app_id,
        privateJwk: keys.app.private_jwk,
        kid: keys.app.kid,
        jtiStore: new MemoryJtiStore(),
        fetch: svc.fetch,
      });
      expect(await c.lookup('account:1').catch((e) => e)).toBeInstanceOf(DacServiceError);
      expect(svc.calls.map((x) => x.url)).toEqual([`${ORIGIN}/.well-known/dac/t/acme`]);
    }
  });

  test('an unreachable service is a DacServiceError', async () => {
    const c = createDacClient({
      issuer: keys.issuer,
      appId: keys.app.app_id,
      privateJwk: keys.app.private_jwk,
      kid: keys.app.kid,
      jtiStore: new MemoryJtiStore(),
      fetch: (async () => {
        throw new TypeError('network down at https://age.example.org');
      }) as unknown as typeof fetch,
    });
    const err = await c.lookup('account:1').catch((e) => e);
    expect(err).toBeInstanceOf(DacServiceError);
    expect(err.message).not.toContain('example.org');
  });
});

describe('response limits', () => {
  test('an oversized body is cut off while streaming', async () => {
    let sent = 0;
    const huge = new ReadableStream<Uint8Array>({
      pull(c) {
        sent += 16384;
        if (sent > 10 * 1024 * 1024) c.close();
        else c.enqueue(new Uint8Array(16384));
      },
    });
    const { c } = client({
      [METADATA.lookup_endpoint]: () =>
        new Response(huge, { status: 200, headers: { 'content-type': 'application/jwt' } }),
    });
    const err = await c.lookup('account:1').catch((e) => e);
    expect(err).toBeInstanceOf(DacServiceError);
    expect(err.message).toBe('DAC service response too large');
    expect(sent).toBeLessThan(256 * 1024);
  });
});

describe('createDacClient', () => {
  const base: DacClientOptions = {
    issuer: keys.issuer,
    appId: keys.app.app_id,
    privateJwk: keys.app.private_jwk,
    kid: keys.app.kid,
    jtiStore: new MemoryJtiStore(),
  };
  test('rejects bad options', async () => {
    expect(() => createDacClient({ ...base, appId: 'Shop' })).toThrow(DacUsageError);
    expect(() => createDacClient({ ...base, kid: '' })).toThrow(DacUsageError);
    expect(() => createDacClient({ ...base, issuer: 'https://age.example.org/t/acme/' })).toThrow(
      DacUsageError,
    );
    // A public key cannot sign: the first call fails, without echoing the key.
    const { calls, c } = client({}, { privateJwk: keys.app.jwks.keys[0]! });
    const err = await c.lookup('account:1').catch((e) => e);
    expect(err).toBeInstanceOf(DacUsageError);
    expect(err.message).not.toContain(String(keys.app.jwks.keys[0]!.x));
    expect(calls.filter((x) => x.method === 'POST')).toHaveLength(0);
    // Right shape, junk coordinates: still a DacUsageError, not a raw WebCrypto error.
    const junk = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA', d: 'AAAA' };
    const j = client({}, { privateJwk: junk });
    expect(await j.c.lookup('account:1').catch((e) => e)).toBeInstanceOf(DacUsageError);
  });
});
