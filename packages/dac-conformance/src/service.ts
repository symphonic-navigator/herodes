// SPDX-License-Identifier: MIT
//
// The service suite: checks a DAC v1 service (an age check service tenant)
// against spec/dac-v1.md section 10, from the outside, as an app would see it.
// The browser part of each flow is left to `driveBrowser`, which the service
// under test supplies (for Herodes: a scripted browser and the mock driver),
// because only the service knows how to make its proof source end a flow in a
// given way.

import type { JWK } from 'jose';
import {
  decode,
  newSigningKey,
  randomId,
  type SigningKey,
  signingKeyFrom,
  signRaw,
  unsigned,
  verifiesWith,
} from './jws';
import { ensure, fail, Recorder, type SuiteReport, skip } from './report';
import { loopbackOrigin, type SchemaName, schemaErrors } from './schemas';
import { DEFAULT_TIMING_TOLERANCE_MS, interleavedMeans, spread, timed } from './timing';

/**
 * The ways a flow can end that DAC 6 lists. Every one of them must look the
 * same to the app; only `confirmed` may answer `confirmed`.
 */
export type ExitKind =
  | 'confirmed'
  | 'not_old_enough'
  | 'abort'
  | 'back'
  | 'technical_failure'
  | 'outage'
  | 'no_method'
  | 'timeout'
  | 'blocked';

/** In the order the suite runs them; `blocked` reuses the subject of `not_old_enough`. */
export const EXIT_KINDS: readonly ExitKind[] = [
  'confirmed',
  'not_old_enough',
  'abort',
  'back',
  'technical_failure',
  'outage',
  'no_method',
  'timeout',
  'blocked',
];

export interface AppCredentials {
  /** The app_id the service registered. */
  appId: string;
  /** The app's private ES256 key; its public part is registered with the service. */
  privateJwk: JWK;
  /** The `kid` the public key is registered under. */
  kid: string;
}

export interface ServiceTarget {
  /** The tenant's metadata URL, e.g. https://age.example.org/.well-known/dac/t/acme. */
  metadataUrl: string;
  /** An app registered with the tenant, and one of its return URIs. */
  app: AppCredentials & { returnUri: string };
  /** A second app of the same tenant: enables the code-binding and `account:` checks. */
  otherApp?: AppCredentials;
  /**
   * Takes a browser from `startUrl` to the end `end` of the flow and returns
   * the URL the service finally sent the browser to (`<return_uri>?code=…`),
   * without loading it. `subject` is the vouched subject of the request; for
   * `blocked` it is the subject that has just ended `not_old_enough`.
   */
  driveBrowser(startUrl: string, end: ExitKind, subject: string): Promise<string>;
  /** Extra request claims for an end, for example a profile that has no method left. */
  requestFor?(end: ExitKind): { profile?: string } | undefined;
  /** The ends this service can produce; default all of `EXIT_KINDS`. */
  ends?: readonly ExitKind[];
  /** Defaults to the global fetch. Redirects are never followed. */
  fetch?: typeof fetch;
  /** The service's clock as NumericDate seconds; defaults to the system clock. */
  now?: () => number;
  /** Allowed spread of endpoint times across outcomes; default 100 ms. */
  timingToleranceMs?: number;
  /** Rounds of the lookup timing check; default 10. */
  lookupRuns?: number;
}

const ENDPOINTS = [
  'jwks_uri',
  'pushed_request_endpoint',
  'start_endpoint',
  'token_endpoint',
  'lookup_endpoint',
  'delete_endpoint',
] as const;

interface Metadata {
  issuer: string;
  jwks_uri: string;
  pushed_request_endpoint: string;
  start_endpoint: string;
  token_endpoint: string;
  lookup_endpoint: string;
  delete_endpoint: string;
}

const ANSWER_CLAIMS = ['iss', 'aud', 'iat', 'exp', 'jti', 'req', 'state', 'result'];
const CODE = /^[A-Za-z0-9_-]{43}$/;
const INVALID = '{"error":"invalid_request"}';

interface App extends SigningKey {
  appId: string;
}

interface TokenCall {
  status: number;
  /** Headers without `date`, sorted, as one string. */
  headers: string;
  length: number;
  ms: number;
  result?: string;
}

interface FlowRun {
  end: ExitKind;
  subject: string;
  ok: boolean;
  answer?: TokenCall;
  refused?: TokenCall;
}

/** The issuer a metadata URL belongs to (DAC 4.2, RFC 8414 insertion rule). */
export function issuerOf(metadataUrl: string): string {
  const url = new URL(metadataUrl);
  const prefix = '/.well-known/dac/';
  if (!url.pathname.startsWith(prefix) || url.search || url.hash) {
    throw new TypeError('metadataUrl must look like https://<host>/.well-known/dac/t/<tenant>');
  }
  return `${url.origin}/${url.pathname.slice(prefix.length)}`;
}

const headerLine = (res: Response): string =>
  JSON.stringify(
    [...res.headers.entries()]
      .filter(([k]) => k !== 'date')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

/** Runs the service suite and returns its report; it never throws for a failed check. */
export async function runServiceSuite(target: ServiceTarget): Promise<SuiteReport> {
  const r = new Recorder();
  const http = target.fetch ?? globalThis.fetch;
  const fetchManual = (url: string, init: RequestInit = {}) =>
    http(url, { ...init, redirect: 'manual' });
  const now = target.now ?? (() => Math.floor(Date.now() / 1000));
  const tolerance = target.timingToleranceMs ?? DEFAULT_TIMING_TOLERANCE_MS;
  const ends = EXIT_KINDS.filter((e) => (target.ends ?? EXIT_KINDS).includes(e));
  const issuer = issuerOf(target.metadataUrl);
  const loopback = loopbackOrigin(issuer);
  const schema = (name: SchemaName, value: unknown, what: string) => {
    const errors = schemaErrors(name, value, loopback);
    ensure(errors.length === 0, `${what} does not match the ${name} schema: ${errors.join(', ')}`);
  };

  const app: App = {
    ...(await signingKeyFrom(target.app.privateJwk, target.app.kid)),
    appId: target.app.appId,
  };
  const otherApp: App | null = target.otherApp
    ? {
        ...(await signingKeyFrom(target.otherApp.privateJwk, target.otherApp.kid)),
        appId: target.otherApp.appId,
      }
    : null;
  const stranger = await newSigningKey(target.app.kid);

  // ---- Discovery (DAC 4.2) ----------------------------------------------

  let meta: Metadata | null = null;
  let jwks: JWK[] = [];
  await r.check('metadata', '4.2', 'Metadata is served, valid, and names this issuer', async () => {
    const res = await fetchManual(target.metadataUrl);
    ensure(res.status === 200, `metadata answered ${res.status}`);
    const body = await res.json().catch(() => fail('metadata is not JSON'));
    schema('metadata', body, 'metadata');
    ensure(body.issuer === issuer, 'metadata issuer is not the issuer of the metadata URL');
    const origin = new URL(issuer).origin;
    for (const name of ENDPOINTS) {
      ensure(new URL(body[name]).origin === origin, `${name} is not on the issuer's origin`);
    }
    meta = body as Metadata;
  });
  if (!meta) return r.report('service');
  const m: Metadata = meta;

  await r.check('jwks', '4.2', 'The JWKS lists public EC P-256 keys with a kid', async () => {
    const res = await fetchManual(m.jwks_uri);
    ensure(res.status === 200, `JWKS answered ${res.status}`);
    const body = await res.json().catch(() => fail('JWKS is not JSON'));
    ensure(Array.isArray(body?.keys) && body.keys.length > 0, 'JWKS has no keys');
    for (const k of body.keys as JWK[]) {
      ensure(typeof k.kid === 'string' && k.kid !== '', 'a key has no kid');
      ensure(k.kty === 'EC' && k.crv === 'P-256', 'a key is not EC P-256');
      ensure(!('d' in k), 'a key publishes its private part');
    }
    jwks = body.keys;
  });

  // ---- Messages ---------------------------------------------------------

  const claims = (who: App, extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const iat = now();
    return { iss: who.appId, aud: issuer, iat, exp: iat + 120, jti: randomId(), ...extra };
  };
  const header = (typ: string, who: App) => ({ alg: 'ES256', typ, kid: who.kid });
  const sign = (typ: string, payload: Record<string, unknown>, who: App = app) =>
    signRaw(header(typ, who), payload, who.key);
  /** Posts one form field; the time includes reading the whole body. */
  const post = (url: string, field: string, value: string) =>
    timed(async () => {
      const res = await fetchManual(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ [field]: value }).toString(),
      });
      const bytes = await res.arrayBuffer();
      return new Response(bytes.byteLength === 0 ? null : bytes, {
        status: res.status,
        headers: res.headers,
      });
    });
  const flowClaims = (extra: Record<string, unknown> = {}) => ({
    return_uri: target.app.returnUri,
    state: randomId(24),
    ...extra,
  });

  /** A refusal must be exactly 400 {"error":"invalid_request"}; returns its bytes. */
  const refused = async (res: Response): Promise<string> => {
    const text = await res.text();
    ensure(res.status === 400, `answered ${res.status} instead of 400`);
    ensure(text === INVALID, 'the refusal body is not {"error":"invalid_request"}');
    schema('error', JSON.parse(text), 'the refusal');
    return text;
  };

  /** Checks an answer response and returns what the uniformity checks compare. */
  const answerOf = async (
    res: Response,
    ms: number,
    expect: { req: string; state?: string; who?: App },
  ): Promise<TokenCall> => {
    ensure(res.status === 200, `answered ${res.status} instead of 200`);
    const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
    ensure(type === 'application/jwt', 'the answer is not application/jwt');
    ensure(!res.headers.has('set-cookie'), 'the answer sets a cookie');
    const headers = headerLine(res);
    const body = (await res.text()).trim();
    const d = decode(body);
    ensure(d, 'the answer is not a compact JWS');
    schema('header', d.header, 'the answer header');
    ensure(d.header.typ === 'dac-answer+jwt', 'the answer typ is not dac-answer+jwt');
    const key = jwks.find((k) => k.kid === d.header.kid);
    ensure(key, 'the answer kid is not in the JWKS');
    ensure(await verifiesWith(body, key), 'the answer signature does not verify');
    schema('answer', d.payload, 'the answer');
    for (const c of Object.keys(d.payload)) {
      ensure(ANSWER_CLAIMS.includes(c), 'the answer carries a claim DAC 5.6 does not list');
    }
    const p = d.payload;
    ensure(p.iss === issuer, 'iss is not the issuer');
    ensure(p.aud === (expect.who ?? app).appId, 'aud is not the app_id');
    ensure(p.req === expect.req, 'req is not the jti of the request');
    if (expect.state === undefined) ensure(!('state' in p), 'a lookup answer carries state');
    else ensure(p.state === expect.state, 'state is not the request state');
    const iat = p.iat as number;
    ensure((p.exp as number) - iat === 300, 'exp is not iat + 300');
    ensure(Math.abs(iat - now()) <= 30, 'iat is more than 30 s away from now');
    answerJtis.push(p.jti as string);
    return { status: res.status, headers, length: body.length, ms, result: p.result as string };
  };
  const answerJtis: string[] = [];
  const subjectFresh = () => `email:dac-conformance-${crypto.randomUUID()}@example.org`;

  const push = async (extra: Record<string, unknown>, who: App = app) => {
    const payload = claims(who, extra);
    const { value: res } = await post(
      m.pushed_request_endpoint,
      'request',
      await sign('dac-request+jwt', payload, who),
    );
    return { res, payload };
  };

  // ---- Pushed requests (DAC 5.1) ----------------------------------------

  await r.check(
    'par.accept',
    '5.1',
    'A valid pushed request gets 201 and a request_uri',
    async () => {
      const { res } = await push(flowClaims());
      ensure(res.status === 201, `answered ${res.status} instead of 201`);
      const body = await res.json().catch(() => fail('the response is not JSON'));
      schema('par-response', body, 'the response');
    },
  );

  type Rejection = [id: string, what: string, make: () => Promise<string>];

  /**
   * What every app-signed message must be refused for (DAC 4.1, 5), built for
   * one message type: `body` gives the message's own claims, `otherTyp` a
   * valid typ of another message.
   */
  const messageRejections = (
    typ: string,
    otherTyp: string,
    body: () => Record<string, unknown>,
  ): Rejection[] => {
    const with_ = (extra: Record<string, unknown> = {}) => claims(app, { ...body(), ...extra });
    const at = (iat: number, life: number) => with_({ iat, exp: iat + life });
    return [
      ['not-jws', 'a value that is not a JWS', async () => 'not-a-jws'],
      [
        'unsigned',
        'an unsigned message (alg none)',
        async () => unsigned(header(typ, app), with_()),
      ],
      [
        'wrong-key',
        'a message signed by another key under the registered kid',
        () => signRaw(header(typ, app), with_(), stranger.key),
      ],
      [
        'unknown-kid',
        'a message under a kid not registered for the app',
        () => signRaw({ ...header(typ, app), kid: `${app.kid}-unknown` }, with_(), app.key),
      ],
      [
        'alg',
        'a message whose header says another alg',
        () => signRaw({ ...header(typ, app), alg: 'ES384' }, with_(), app.key),
      ],
      ['typ', `a message with the typ ${otherTyp}`, () => sign(otherTyp, with_())],
      [
        'jwk-header',
        'a message that brings its own key in a jwk header',
        () => signRaw({ ...header(typ, app), jwk: stranger.publicJwk }, with_(), stranger.key),
      ],
      [
        'crit',
        'a message with an unknown critical header',
        () => signRaw({ ...header(typ, app), crit: ['dac-x'], 'dac-x': 1 }, with_(), app.key),
      ],
      ['expired', 'an expired message', () => sign(typ, at(now() - 200, 120))],
      ['future', 'a message issued 60 s in the future', () => sign(typ, at(now() + 60, 120))],
      ['lifetime', 'a message that lives 121 s', () => sign(typ, at(now(), 121))],
      ['aud', 'a message for another audience', () => sign(typ, with_({ aud: `${issuer}x` }))],
      [
        'iss',
        'a message from an app that is not registered',
        () => sign(typ, with_({ iss: `${app.appId}-unknown` })),
      ],
      ['jti', 'a jti of 15 characters', () => sign(typ, with_({ jti: 'a'.repeat(15) }))],
    ];
  };

  const rejections: Rejection[] = [
    ...messageRejections('dac-request+jwt', 'dac-lookup+jwt', () => flowClaims()),
    [
      'return-uri-slash',
      'a return_uri with a trailing slash added',
      () =>
        sign(
          'dac-request+jwt',
          claims(app, flowClaims({ return_uri: `${target.app.returnUri}/` })),
        ),
    ],
    [
      'return-uri-query',
      'a return_uri with a query added',
      () =>
        sign(
          'dac-request+jwt',
          claims(app, flowClaims({ return_uri: `${target.app.returnUri}?x=1` })),
        ),
    ],
    [
      'state',
      'a state of 15 characters',
      () => sign('dac-request+jwt', claims(app, flowClaims({ state: 'a'.repeat(15) }))),
    ],
    [
      'no-state',
      'a request without state',
      () => sign('dac-request+jwt', claims(app, { return_uri: target.app.returnUri })),
    ],
    [
      'subject-and-confirm-email',
      'subject and confirm_email together',
      () =>
        sign(
          'dac-request+jwt',
          claims(
            app,
            flowClaims({ subject: 'email:a@example.org', confirm_email: 'a@example.org' }),
          ),
        ),
    ],
  ];
  const refusalBodies: string[] = [];
  for (const [id, what, make] of rejections) {
    await r.check(`par.reject.${id}`, '5.1', `Refuses ${what}`, async () => {
      const { value: res } = await post(m.pushed_request_endpoint, 'request', await make());
      refusalBodies.push(await refused(res));
    });
  }
  await r.check('par.reject.replay', '5.1', 'Refuses a replayed jti', async () => {
    const jws = await sign('dac-request+jwt', claims(app, flowClaims()));
    const first = (await post(m.pushed_request_endpoint, 'request', jws)).value;
    ensure(first.status === 201, `the first request answered ${first.status}`);
    await first.body?.cancel();
    refusalBodies.push(
      await refused((await post(m.pushed_request_endpoint, 'request', jws)).value),
    );
  });

  // ---- Browser start (DAC 5.2) ------------------------------------------

  await r.check('start.unknown', '5.2', 'An unknown request_uri never redirects', async () => {
    const url = new URL(m.start_endpoint);
    url.searchParams.set('request_uri', `urn:dac:request:${randomId()}`);
    const res = await fetchManual(url.toString());
    await res.body?.cancel();
    ensure(res.status < 300 || res.status >= 400, 'an unknown request_uri redirects');
    ensure(!res.headers.has('location'), 'an unknown request_uri carries a Location');
  });

  await r.check(
    'start.single-use',
    '5.2',
    'A request_uri opened once cannot be opened again by another browser',
    async () => {
      const { res } = await push(flowClaims({ subject: subjectFresh() }));
      ensure(res.status === 201, `the pushed request answered ${res.status}`);
      const { request_uri } = (await res.json()) as { request_uri: string };
      const url = new URL(m.start_endpoint);
      url.searchParams.set('request_uri', request_uri);
      // Two browsers without cookies; the second must not get what the first got.
      const first = await fetchManual(url.toString());
      const firstBody = await first.text();
      const second = await fetchManual(url.toString());
      const secondBody = await second.text();
      ensure(
        (second.status < 300 || second.status >= 400) && !second.headers.has('location'),
        'a used request_uri redirects',
      );
      ensure(
        second.status !== first.status || secondBody !== firstBody,
        'a second browser gets the same start as the first',
      );
    },
  );

  // ---- Flows (DAC 5.2 to 5.4, 6) ----------------------------------------

  const runs: FlowRun[] = [];
  let notOldEnoughSubject: string | null = null;
  const reusedEnds: ExitKind[] = [];
  const tokenRefusals: TokenCall[] = [];

  const redeem = async (code: string, who: App = app) =>
    post(m.token_endpoint, 'assertion', await sign('dac-redeem+jwt', claims(who, { code }), who));

  /** Pushes, drives the browser and checks the return; returns the code. */
  const flow = async (end: ExitKind, subject: string) => {
    const { res, payload } = await push(flowClaims({ subject, ...target.requestFor?.(end) }));
    ensure(res.status === 201, `the pushed request answered ${res.status}`);
    const { request_uri } = (await res.json()) as { request_uri: string };
    const start = new URL(m.start_endpoint);
    start.searchParams.set('request_uri', request_uri);
    const startUrl = start.toString();
    let back: string;
    try {
      back = await target.driveBrowser(startUrl, end, subject);
    } catch {
      return fail('the browser driver did not reach the end');
    }
    const joiner = target.app.returnUri.includes('?') ? '&' : '?';
    ensure(
      typeof back === 'string' && back.startsWith(`${target.app.returnUri}${joiner}code=`),
      'the browser was not sent to return_uri?code=',
    );
    const url = new URL(back);
    const params = [...url.searchParams.keys()];
    const own = [...new URL(target.app.returnUri).searchParams.keys()];
    ensure(
      params.length === own.length + 1 && params.at(-1) === 'code',
      'the return carries more than the code',
    );
    const code = url.searchParams.get('code') ?? '';
    ensure(CODE.test(code), 'the code is not 43 characters of base64url');
    // Nothing else, not even a fragment.
    ensure(
      back === `${target.app.returnUri}${joiner}code=${code}`,
      'the return carries more than the code',
    );
    // The used request_uri must never redirect again (DAC 5.2, single use).
    const again = await fetchManual(startUrl);
    await again.body?.cancel();
    ensure(
      (again.status < 300 || again.status >= 400) && !again.headers.has('location'),
      'a used request_uri redirects again',
    );
    return { code, req: payload.jti as string, state: payload.state as string };
  };

  for (const end of ends) {
    const subject: string =
      end === 'blocked' ? (notOldEnoughSubject ?? subjectFresh()) : subjectFresh();
    const run: FlowRun = { end, subject, ok: false };
    runs.push(run);
    let ret: { code: string; req: string; state: string } | null = null;
    await r.check(
      `flow.${end}.return`,
      '5.3, 6',
      `Ends "${end}" at return_uri?code= with nothing else`,
      async () => {
        ret = await flow(end, subject);
      },
    );
    if (!ret) continue;
    const got: { code: string; req: string; state: string } = ret;
    if (end === 'confirmed' && otherApp) {
      await r.check(
        'token.other-app',
        '5.4',
        'A code presented by another app is refused and stays valid for its own',
        async () => {
          const { value: res, ms } = await redeem(got.code, otherApp);
          tokenRefusals.push({ status: res.status, headers: '', length: 0, ms });
          await refused(res);
        },
      );
    }
    await r.check(
      `flow.${end}.answer`,
      '5.4, 5.6',
      `The code of "${end}" redeems to a valid answer, ${end === 'confirmed' ? 'confirmed' : 'not_confirmed'}`,
      async () => {
        const { value: res, ms } = await redeem(got.code);
        run.answer = await answerOf(res, ms, { req: got.req, state: got.state });
        const want = end === 'confirmed' ? 'confirmed' : 'not_confirmed';
        ensure(run.answer.result === want, `the answer is not ${want}`);
        run.ok = true;
      },
    );
    if (run.ok && end === 'not_old_enough') notOldEnoughSubject = subject;
    if (run.ok) {
      const { value: res, ms } = await redeem(got.code);
      run.refused = { status: res.status, headers: '', length: 0, ms };
      try {
        refusalBodies.push(await refused(res));
      } catch {
        reusedEnds.push(end);
      }
    }
  }

  await r.check(
    'token.single-use',
    '5.4',
    'A second redemption of a code is refused, for every end',
    () => {
      if (!runs.some((x) => x.ok)) skip('no flow completed');
      ensure(reusedEnds.length === 0, `codes redeem twice: ${reusedEnds.join(', ')}`);
    },
  );

  const done = runs.filter((x) => x.ok && x.answer);
  await r.check(
    'uniform.answers',
    '6',
    'Every end answers with the same status, headers and size',
    () => {
      if (done.length < 2) skip('fewer than two ends completed');
      const first = done[0]?.answer as TokenCall;
      for (const x of done) {
        const a = x.answer as TokenCall;
        ensure(a.status === first.status, `"${x.end}" answers with another status`);
        ensure(a.headers === first.headers, `"${x.end}" answers with other headers`);
        ensure(a.length === first.length, `"${x.end}" answers with another size`);
      }
    },
  );
  await r.check(
    'uniform.timing',
    '6, 7',
    `The token endpoint takes the same time for every end and for a refusal (within ${tolerance} ms)`,
    () => {
      if (done.length < 2) skip('fewer than two ends completed');
      const times = [
        ...done.map((x) => (x.answer as TokenCall).ms),
        ...done.flatMap((x) => (x.refused ? [x.refused.ms] : [])),
        ...tokenRefusals.map((t) => t.ms),
      ];
      ensure(spread(times) <= tolerance, `token times spread over ${Math.round(spread(times))} ms`);
    },
  );

  // ---- Token endpoint refusals (DAC 5.4) --------------------------------

  // A live code makes the refusals mean something: a service that skipped a
  // check would answer 200 for it.
  let liveCode: string | null = null;
  if (ends.length > 0) {
    const end: ExitKind = ends.includes('abort') ? 'abort' : (ends[0] as ExitKind);
    try {
      liveCode = (await flow(end, subjectFresh())).code;
    } catch {
      liveCode = null;
    }
  }
  const code = liveCode ?? randomId(32);
  const tokenRejections: Rejection[] = [
    [
      'unknown-code',
      'an unknown code',
      () => sign('dac-redeem+jwt', claims(app, { code: randomId(32) })),
    ],
    ...messageRejections('dac-redeem+jwt', 'dac-request+jwt', () => ({ code })),
  ];
  for (const [id, what, make] of tokenRejections) {
    await r.check(`token.reject.${id}`, '5.4', `Refuses ${what}`, async () => {
      const { value: res } = await post(m.token_endpoint, 'assertion', await make());
      refusalBodies.push(await refused(res));
    });
  }
  await r.check(
    'token.reject.replay',
    '5.4',
    'A valid assertion after the refused ones redeems the code; its replay is refused',
    async () => {
      if (!liveCode) skip('no flow completed');
      const jws = await sign('dac-redeem+jwt', claims(app, { code: liveCode }));
      const first = (await post(m.token_endpoint, 'assertion', jws)).value;
      ensure(first.status === 200, `the valid assertion answered ${first.status}`);
      refusalBodies.push(await refused((await post(m.token_endpoint, 'assertion', jws)).value));
    },
  );

  // ---- Lookup and deletion (DAC 5.5, 5.7, 7) ----------------------------

  const confirmedSubject = runs.find((x) => x.end === 'confirmed' && x.ok)?.subject;
  const blockedSubject = runs.find((x) => x.end === 'not_old_enough' && x.ok)?.subject;
  const unknownSubject = subjectFresh();

  const lookup = async (subject: string, who: App = app) => {
    const payload = claims(who, { subject });
    const { value: res, ms } = await post(
      m.lookup_endpoint,
      'request',
      await sign('dac-lookup+jwt', payload, who),
    );
    return { res, ms, req: payload.jti as string };
  };

  const lookupTitle = 'Confirmed, blocked and unknown subjects get valid answers of one shape';
  if (!confirmedSubject || !blockedSubject) {
    r.skipped(
      'lookup.answers',
      '5.5, 7',
      lookupTitle,
      'needs the confirmed and not_old_enough ends',
    );
  } else {
    await r.check('lookup.answers', '5.5, 7', lookupTitle, async () => {
      const calls: TokenCall[] = [];
      for (const [subject, want] of [
        [confirmedSubject, 'confirmed'],
        [blockedSubject, 'not_confirmed'],
        [unknownSubject, 'not_confirmed'],
      ] as const) {
        const { res, ms, req } = await lookup(subject);
        const a = await answerOf(res, ms, { req });
        ensure(a.result === want, `a lookup answered ${a.result} instead of ${want}`);
        calls.push(a);
      }
      const [first] = calls as [TokenCall];
      for (const a of calls) {
        ensure(a.headers === first.headers, 'lookups answer with different headers');
        ensure(a.length === first.length, 'lookups answer with different sizes');
      }
    });
    const runsN = target.lookupRuns ?? 10;
    await r.check(
      'lookup.timing',
      '7',
      `A lookup takes the same time for confirmed, blocked and unknown (within ${tolerance} ms)`,
      async () => {
        const means = await interleavedMeans(
          [confirmedSubject, blockedSubject, unknownSubject].map(
            (s) => async () => (await lookup(s)).res.body?.cancel(),
          ),
          runsN,
        );
        ensure(
          spread(means) <= tolerance,
          `mean lookup times spread over ${Math.round(spread(means))} ms`,
        );
      },
    );
  }

  // Against a confirmed subject: a service that skipped a check would answer 200.
  const probeSubject = confirmedSubject ?? unknownSubject;
  const lookupRejections: Rejection[] = [
    ...messageRejections('dac-lookup+jwt', 'dac-delete+jwt', () => ({ subject: probeSubject })),
    ['no-subject', 'a lookup without subject', () => sign('dac-lookup+jwt', claims(app))],
  ];
  for (const [id, what, make] of lookupRejections) {
    await r.check(`lookup.reject.${id}`, '5.5', `Refuses ${what}`, async () => {
      const { value: res } = await post(m.lookup_endpoint, 'request', await make());
      refusalBodies.push(await refused(res));
    });
  }
  const deleteRejections: Rejection[] = [
    ...messageRejections('dac-delete+jwt', 'dac-lookup+jwt', () => ({ subject: probeSubject })),
    ['no-subject', 'a deletion without subject', () => sign('dac-delete+jwt', claims(app))],
  ];
  for (const [id, what, make] of deleteRejections) {
    await r.check(`delete.reject.${id}`, '5.7', `Refuses ${what}`, async () => {
      const { value: res } = await post(m.delete_endpoint, 'request', await make());
      refusalBodies.push(await refused(res));
    });
  }
  await r.check('delete.reject.replay', '5.7', 'Refuses a replayed deletion jti', async () => {
    const jws = await sign('dac-delete+jwt', claims(app, { subject: unknownSubject }));
    const first = (await post(m.delete_endpoint, 'request', jws)).value;
    ensure(first.status === 204, `the first deletion answered ${first.status}`);
    refusalBodies.push(await refused((await post(m.delete_endpoint, 'request', jws)).value));
  });
  await r.check('lookup.reject.replay', '5.5', 'Refuses a replayed lookup jti', async () => {
    const jws = await sign('dac-lookup+jwt', claims(app, { subject: unknownSubject }));
    const first = (await post(m.lookup_endpoint, 'request', jws)).value;
    ensure(first.status === 200, `the first lookup answered ${first.status}`);
    await first.body?.cancel();
    refusalBodies.push(await refused((await post(m.lookup_endpoint, 'request', jws)).value));
  });

  await r.check('refusals.same-bytes', '5.1', 'Every refusal has the same bytes', () => {
    if (refusalBodies.length === 0) skip('no refusal was collected');
    ensure(new Set(refusalBodies).size === 1, 'refusals differ');
  });

  const accountTitle = 'An account: subject is answered only for the app that confirmed it';
  if (!otherApp) {
    r.skipped('lookup.account-scope', '5.5', accountTitle, 'needs otherApp');
  } else if (!ends.includes('confirmed')) {
    r.skipped('lookup.account-scope', '5.5', accountTitle, 'needs the confirmed end');
  } else {
    await r.check('lookup.account-scope', '5.5', accountTitle, async () => {
      const subject = `account:dac-conformance-${crypto.randomUUID()}`;
      const ret = await flow('confirmed', subject);
      const { value: res, ms } = await redeem(ret.code);
      const a = await answerOf(res, ms, { req: ret.req, state: ret.state });
      ensure(a.result === 'confirmed', 'the account flow did not confirm');
      const own = await lookup(subject);
      const mine = await answerOf(own.res, own.ms, { req: own.req });
      ensure(mine.result === 'confirmed', 'the app that confirmed it gets not_confirmed');
      const theirs = await lookup(subject, otherApp);
      const other = await answerOf(theirs.res, theirs.ms, { req: theirs.req, who: otherApp });
      ensure(other.result === 'not_confirmed', 'another app gets confirmed');
    });
  }

  const deleteTitle =
    'Refused deletions delete nothing; deletion answers 204 whether or not a record existed, in the same time';
  if (!confirmedSubject) {
    r.skipped('delete', '5.7, 7', deleteTitle, 'needs the confirmed end');
  } else {
    await r.check('delete', '5.7, 7', deleteTitle, async () => {
      const del = async (subject: string) =>
        post(m.delete_endpoint, 'request', await sign('dac-delete+jwt', claims(app, { subject })));
      // Every refused deletion above named this subject: it must still be confirmed.
      const before = await lookup(confirmedSubject);
      const b = await answerOf(before.res, before.ms, { req: before.req });
      ensure(b.result === 'confirmed', 'a refused deletion deleted the record');
      const existing = await del(confirmedSubject);
      const missing = await del(subjectFresh());
      for (const { value: res } of [existing, missing]) {
        ensure(res.status === 204, `deletion answered ${res.status} instead of 204`);
        ensure((await res.text()) === '', 'deletion answered with a body');
      }
      ensure(
        headerLine(existing.value) === headerLine(missing.value),
        'deletion of an existing and a missing record answer with different headers',
      );
      ensure(
        Math.abs(existing.ms - missing.ms) <= tolerance,
        `deletion times differ by ${Math.round(Math.abs(existing.ms - missing.ms))} ms`,
      );
      const after = await lookup(confirmedSubject);
      const a = await answerOf(after.res, after.ms, { req: after.req });
      ensure(a.result === 'not_confirmed', 'a deleted subject is still confirmed');
    });
  }

  await r.check('answer.jti-unique', '5.6', 'Every answer has its own jti', () => {
    if (answerJtis.length < 2) skip('fewer than two answers');
    ensure(new Set(answerJtis).size === answerJtis.length, 'two answers share a jti');
  });

  return r.report('service');
}
