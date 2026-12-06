// SPDX-License-Identifier: MIT
//
// The client suite: checks a DAC v1 client (what an app runs on its server)
// against spec/dac-v1.md section 10. The suite plays the service: it serves
// metadata, a JWKS and every endpoint through the `fetch` it hands the client,
// checks each message the client signs, and answers with valid and broken
// answers. A conforming client accepts the valid ones and refuses every
// broken one (DAC 5.6, 9).

import {
  b64url,
  decode,
  newSigningKey,
  randomId,
  type SigningKey,
  signRaw,
  verifiesWith,
} from './jws';
import { ensure, fail, Recorder, type SuiteReport, skip } from './report';
import { type SchemaName, schemaErrors } from './schemas';

export type DacResult = 'confirmed' | 'not_confirmed';

/** The client under test, wrapped to the four calls of DAC 5. */
export interface ClientAdapter {
  /** Pushes a signed request; returns where to send the browser and the request's jti. */
  startFlow(p: {
    returnUri: string;
    state: string;
    subject?: string;
  }): Promise<{ redirectUrl: string; requestJti: string }>;
  /** Redeems a code and verifies the answer; throws for anything it cannot trust. */
  redeem(code: string, expect: { requestJti: string; state: string }): Promise<DacResult>;
  /** Looks a subject up; throws for anything it cannot trust. */
  lookup(subject: string): Promise<DacResult>;
  /** Deletes a subject, if the client offers it. */
  delete?(subject: string): Promise<void>;
}

export interface ClientUnderTest {
  /**
   * Creates a fresh client (with its own answer-jti memory) for one app at
   * `issuer`. It must send every request through `fetch` and read the time
   * from `now` (NumericDate seconds).
   */
  create(o: {
    issuer: string;
    appId: string;
    privateJwk: import('jose').JWK;
    kid: string;
    fetch: typeof fetch;
    now: () => number;
  }): ClientAdapter | Promise<ClientAdapter>;
}

const ORIGIN = 'https://age.example.org';
const ISSUER = `${ORIGIN}/t/conformance`;
const APP_ID = 'conformance-app';
const RETURN_URI = 'https://app.example.org/age/return';
const ELSEWHERE = 'https://elsewhere.example.org';

const META = {
  issuer: ISSUER,
  dac_versions: ['1'],
  jwks_uri: `${ORIGIN}/.well-known/dac/t/conformance/jwks.json`,
  pushed_request_endpoint: `${ISSUER}/dac/v1/par`,
  start_endpoint: `${ISSUER}/dac/v1/start`,
  token_endpoint: `${ISSUER}/dac/v1/token`,
  lookup_endpoint: `${ISSUER}/dac/v1/lookup`,
  delete_endpoint: `${ISSUER}/dac/v1/delete`,
};

type Kind = 'request' | 'redeem' | 'lookup' | 'delete';
const TYP: Record<Kind, string> = {
  request: 'dac-request+jwt',
  redeem: 'dac-redeem+jwt',
  lookup: 'dac-lookup+jwt',
  delete: 'dac-delete+jwt',
};
const FIELD: Record<Kind, string> = {
  request: 'request',
  redeem: 'assertion',
  lookup: 'request',
  delete: 'request',
};
const PATH: Record<string, Kind> = {
  '/t/conformance/dac/v1/par': 'request',
  '/t/conformance/dac/v1/token': 'redeem',
  '/t/conformance/dac/v1/lookup': 'lookup',
  '/t/conformance/dac/v1/delete': 'delete',
};

interface Received {
  kind: Kind;
  /** The message, or null when the body was not one form field of the right name. */
  jws: string | null;
  contentType: string;
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
}

type Responder = (m: Received) => Promise<Response> | Response;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const jwt = (body: string) =>
  new Response(body, { status: 200, headers: { 'content-type': 'application/jwt' } });

/** The fake service: one per check, so nothing leaks between checks. */
class FakeService {
  readonly received: Received[] = [];
  /** URLs the client asked for outside the service's origin. */
  readonly strays: string[] = [];
  readonly responders: Partial<Record<Kind, Responder>> = {};

  constructor(readonly serviceKey: SigningKey) {}

  /** Behaves like fetch, including its redirect modes, so a client that follows one is seen. */
  readonly fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await this.#handle(new Request(input, init));
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) return res;
    const mode = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
    if (mode === 'manual') return res;
    if (mode === 'error') throw new TypeError('redirect');
    return this.fetch(location, { ...init, method: 'POST' });
  }) as typeof fetch;

  async #handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.origin !== ORIGIN) {
      this.strays.push(url.origin);
      return new Response(null, { status: 404 });
    }
    if (req.method === 'GET' && url.pathname === '/.well-known/dac/t/conformance') {
      return json(200, META);
    }
    if (req.method === 'GET' && url.pathname === '/.well-known/dac/t/conformance/jwks.json') {
      return json(200, { keys: [this.serviceKey.publicJwk] });
    }
    const kind = PATH[url.pathname];
    if (req.method !== 'POST' || !kind) return new Response(null, { status: 404 });
    const contentType = req.headers.get('content-type') ?? '';
    const form = new URLSearchParams(await req.text());
    const keys = [...form.keys()];
    const jws = keys.length === 1 && keys[0] === FIELD[kind] ? form.get(FIELD[kind]) : null;
    const d = jws ? decode(jws) : null;
    const m: Received = {
      kind,
      jws,
      contentType,
      header: d?.header ?? {},
      payload: d?.payload ?? {},
    };
    this.received.push(m);
    const responder = this.responders[kind];
    if (responder) return responder(m);
    if (kind === 'request') {
      return json(201, { request_uri: `urn:dac:request:${randomId()}`, expires_in: 60 });
    }
    if (kind === 'delete') return new Response(null, { status: 204 });
    return json(400, { error: 'invalid_request' });
  }

  last(kind: Kind): Received {
    const m = this.received.findLast((x) => x.kind === kind);
    if (!m) fail(`the client sent no ${kind} message`);
    return m;
  }
}

/** Runs the client suite and returns its report; it never throws for a failed check. */
export async function runClientSuite(target: ClientUnderTest): Promise<SuiteReport> {
  const r = new Recorder();
  const appKey = await newSigningKey('conformance-app-1');
  const serviceKey = await newSigningKey('conformance-service-1');
  const stranger = await newSigningKey('conformance-service-1');
  const now = () => Math.floor(Date.now() / 1000);
  const schema = (name: SchemaName, value: unknown, what: string) => {
    const errors = schemaErrors(name, value, null);
    ensure(errors.length === 0, `${what} does not match the ${name} schema: ${errors.join(', ')}`);
  };

  const services: FakeService[] = [];
  const setup = async () => {
    const svc = new FakeService(serviceKey);
    services.push(svc);
    const client = await target.create({
      issuer: ISSUER,
      appId: APP_ID,
      privateJwk: appKey.privateJwk,
      kid: appKey.kid,
      fetch: svc.fetch,
      now,
    });
    return { svc, client };
  };

  /** Checks one message the client signed (DAC 4.1, 5). */
  const checkMessage = async (m: Received) => {
    ensure(m.jws, `the ${m.kind} message is not one form field named ${FIELD[m.kind]}`);
    ensure(
      m.contentType.split(';')[0]?.trim().toLowerCase() === 'application/x-www-form-urlencoded',
      `the ${m.kind} message is not form-encoded`,
    );
    ensure(decode(m.jws), `the ${m.kind} message is not a compact JWS`);
    schema('header', m.header, `the ${m.kind} header`);
    ensure(m.header.typ === TYP[m.kind], `the ${m.kind} typ is not ${TYP[m.kind]}`);
    ensure(m.header.kid === appKey.kid, `the ${m.kind} kid is not the registered one`);
    ensure(await verifiesWith(m.jws, appKey.publicJwk), `the ${m.kind} signature does not verify`);
    schema(m.kind === 'redeem' ? 'redeem' : m.kind, m.payload, `the ${m.kind} message`);
    const p = m.payload;
    ensure(p.iss === APP_ID, `the ${m.kind} iss is not the app_id`);
    ensure(p.aud === ISSUER, `the ${m.kind} aud is not the issuer`);
    const iat = p.iat as number;
    const exp = p.exp as number;
    ensure(exp > iat && exp - iat <= 120, `the ${m.kind} lives longer than 120 s`);
    ensure(Math.abs(iat - now()) <= 30, `the ${m.kind} iat is more than 30 s from now`);
  };

  interface AnswerSpec {
    req: string;
    state?: string;
    result?: string;
    jti?: string;
    /** Claims to set (or, with undefined, to remove). */
    claims?: Record<string, unknown>;
    header?: Record<string, unknown>;
    key?: CryptoKey;
  }
  const answer = (a: AnswerSpec) => {
    const iat = now();
    const payload: Record<string, unknown> = {
      iss: ISSUER,
      aud: APP_ID,
      iat,
      exp: iat + 300,
      jti: a.jti ?? randomId(),
      req: a.req,
      ...(a.state === undefined ? {} : { state: a.state }),
      result: a.result ?? 'confirmed',
    };
    for (const [k, v] of Object.entries(a.claims ?? {})) {
      if (v === undefined) delete payload[k];
      else payload[k] = v;
    }
    return signRaw(
      { alg: 'ES256', typ: 'dac-answer+jwt', kid: serviceKey.kid, ...a.header },
      payload,
      a.key ?? serviceKey.key,
    );
  };

  /**
   * Runs a flow whose token endpoint answers with what `respond` makes from
   * the request; returns the client's result or `rejected`.
   */
  const flowWith = async (
    respond: (ctx: { req: string; state: string }) => Promise<Response>,
    use?: { svc: FakeService; client: ClientAdapter },
  ): Promise<DacResult | 'rejected'> => {
    const { svc, client } = use ?? (await setup());
    const state = randomId(24);
    let requestJti: string;
    try {
      ({ requestJti } = await client.startFlow({ returnUri: RETURN_URI, state }));
    } catch {
      return fail('the client could not start a flow');
    }
    const req = svc.last('request').payload.jti as string;
    const code = randomId(32);
    svc.responders.redeem = (m) =>
      m.payload.code === code ? respond({ req, state }) : json(400, { error: 'invalid_request' });
    try {
      return await client.redeem(code, { requestJti, state });
    } catch {
      return 'rejected';
    }
  };

  // ---- Messages the client signs ----------------------------------------

  await r.check(
    'client.request',
    '3, 5.1',
    'Signs a valid pushed request with a normalised subject and sends the browser to start',
    async () => {
      const { svc, client } = await setup();
      const state = randomId(24);
      const out = await client
        .startFlow({ returnUri: RETURN_URI, state, subject: '  Email:Ana@Example.ORG ' })
        .catch(() => fail('startFlow failed'));
      const m = svc.last('request');
      await checkMessage(m);
      ensure(m.payload.return_uri === RETURN_URI, 'return_uri is not the one given');
      ensure(m.payload.state === state, 'state is not the one given');
      ensure(
        m.payload.subject === 'email:ana@example.org',
        'the subject is not normalised (DAC 3)',
      );
      ensure(out.requestJti === m.payload.jti, 'the returned requestJti is not the jti sent');
      const start = new URL(out.redirectUrl);
      ensure(
        `${start.origin}${start.pathname}` === META.start_endpoint,
        'the browser is not sent to the start endpoint',
      );
      ensure(
        [...start.searchParams.keys()].join() === 'request_uri' &&
          (start.searchParams.get('request_uri') ?? '').startsWith('urn:dac:request:'),
        'the start URL carries more than the request_uri',
      );
    },
  );

  await r.check(
    'client.redeem',
    '5.4, 5.6',
    'Redeems with a valid assertion and accepts a valid confirmed answer',
    async () => {
      const { svc, client } = await setup();
      const result = await flowWith((x) => answer(x).then(jwt), { svc, client });
      await checkMessage(svc.last('redeem'));
      ensure(result === 'confirmed', 'a valid confirmed answer was not accepted as confirmed');
    },
  );

  await r.check(
    'client.not-confirmed',
    '5.6',
    'Accepts a valid not_confirmed answer as not_confirmed',
    async () => {
      const result = await flowWith((x) => answer({ ...x, result: 'not_confirmed' }).then(jwt));
      ensure(result === 'not_confirmed', 'a valid not_confirmed answer was not returned as such');
    },
  );

  await r.check(
    'client.lookup',
    '5.5',
    'Signs a valid lookup and accepts its answer (req = the lookup jti, no state)',
    async () => {
      const { svc, client } = await setup();
      svc.responders.lookup = (m) => answer({ req: m.payload.jti as string }).then(jwt);
      const result = await client
        .lookup('Account:AbC')
        .catch(() => fail('a valid lookup answer was refused'));
      const m = svc.last('lookup');
      await checkMessage(m);
      ensure(m.payload.subject === 'account:AbC', 'the subject is not normalised (DAC 3)');
      ensure(result === 'confirmed', 'the lookup result is not the answer');
    },
  );

  await r.check('client.delete', '5.7', 'Signs a valid deletion', async () => {
    const { svc, client } = await setup();
    if (!client.delete) skip('the client offers no deletion');
    await client.delete('email:ana@example.org').catch(() => fail('a 204 was refused'));
    await checkMessage(svc.last('delete'));
  });

  // ---- Answers the client must refuse (DAC 5.6, 9.4) --------------------

  const otherKey = stranger.key;
  const refusals: Array<
    [string, string, (x: { req: string; state: string }) => Promise<Response>]
  > = [
    [
      'extra-claim',
      'an answer with a claim DAC 5.6 does not list',
      (x) => answer({ ...x, claims: { method: 'mock' } }).then(jwt),
    ],
    [
      'missing-req',
      'an answer without req',
      (x) => answer({ ...x, claims: { req: undefined } }).then(jwt),
    ],
    ['missing-state', 'a flow answer without state', (x) => answer({ req: x.req }).then(jwt)],
    [
      'iss',
      'an answer from another issuer',
      (x) => answer({ ...x, claims: { iss: `${ISSUER}x` } }).then(jwt),
    ],
    [
      'aud',
      'an answer for another app',
      (x) => answer({ ...x, claims: { aud: `${APP_ID}-other` } }).then(jwt),
    ],
    ['req', 'an answer to another request', (x) => answer({ ...x, req: randomId() }).then(jwt)],
    [
      'state',
      'an answer with another state',
      (x) => answer({ ...x, state: randomId(24) }).then(jwt),
    ],
    [
      'expired',
      'an answer that expired a minute ago',
      (x) => {
        const iat = now() - 360;
        return answer({ ...x, claims: { iat, exp: iat + 300 } }).then(jwt);
      },
    ],
    [
      'lifetime',
      'an answer that lives 600 s',
      (x) => {
        const iat = now();
        return answer({ ...x, claims: { iat, exp: iat + 600 } }).then(jwt);
      },
    ],
    [
      'signature',
      'an answer signed by another key under the published kid',
      (x) => answer({ ...x, key: otherKey }).then(jwt),
    ],
    [
      'kid',
      'an answer under a kid the JWKS does not list',
      (x) => answer({ ...x, header: { kid: 'conformance-unknown' } }).then(jwt),
    ],
    [
      'alg',
      'an answer whose header says another alg',
      (x) => answer({ ...x, header: { alg: 'ES384' } }).then(jwt),
    ],
    ['typ', 'an answer with typ JWT', (x) => answer({ ...x, header: { typ: 'JWT' } }).then(jwt)],
    [
      'jwk-header',
      'an answer that brings its own key',
      (x) => answer({ ...x, header: { jwk: stranger.publicJwk }, key: otherKey }).then(jwt),
    ],
    [
      'crit',
      'an answer with an unknown critical header',
      (x) => answer({ ...x, header: { crit: ['dac-x'], 'dac-x': 1 } }).then(jwt),
    ],
    [
      'result',
      'an answer with a result other than the two',
      (x) => answer({ ...x, result: 'adult' }).then(jwt),
    ],
    [
      'unsigned',
      'an unsigned answer',
      async (x) => {
        const signed = await answer(x);
        const [, p] = signed.split('.');
        return jwt(`${b64url(JSON.stringify({ alg: 'none', typ: 'dac-answer+jwt' }))}.${p}.`);
      },
    ],
    [
      'status',
      'a refusal (400 invalid_request)',
      async () => json(400, { error: 'invalid_request' }),
    ],
  ];
  for (const [id, what, respond] of refusals) {
    await r.check(`client.reject.${id}`, '5.6, 9', `Refuses ${what}`, async () => {
      const result = await flowWith(respond);
      ensure(result === 'rejected', `accepted ${what}`);
    });
  }

  await r.check(
    'client.reject.replay',
    '5.6, 9',
    'Refuses an answer whose jti it has seen',
    async () => {
      const use = await setup();
      const jti = randomId();
      const first = await flowWith((x) => answer({ ...x, jti }).then(jwt), use);
      ensure(first === 'confirmed', 'the first answer was not accepted');
      const second = await flowWith((x) => answer({ ...x, jti }).then(jwt), use);
      ensure(second === 'rejected', 'accepted an answer jti it had seen');
    },
  );

  await r.check(
    'client.reject.lookup-state',
    '5.5, 9',
    'Refuses a lookup answer that carries state or answers another lookup',
    async () => {
      for (const make of [
        (m: Received) => answer({ req: m.payload.jti as string, state: randomId(24) }),
        () => answer({ req: randomId() }),
      ]) {
        const { svc, client } = await setup();
        svc.responders.lookup = (m) => make(m).then(jwt);
        const result = await client.lookup('email:ana@example.org').catch(() => 'rejected');
        ensure(result === 'rejected', 'accepted a lookup answer that does not belong to it');
      }
    },
  );

  await r.check(
    'client.no-redirect',
    '1.2, 9',
    'Never follows a redirect with a signed message',
    async () => {
      const { svc, client } = await setup();
      svc.responders.request = () =>
        new Response(null, { status: 307, headers: { location: `${ELSEWHERE}/par` } });
      const result = await client
        .startFlow({ returnUri: RETURN_URI, state: randomId(24) })
        .then(() => 'accepted')
        .catch(() => 'rejected');
      ensure(svc.strays.length === 0, 'the client followed the redirect');
      ensure(result === 'rejected', 'the client took a redirect as a pushed request response');
    },
  );

  await r.check('client.jti-unique', '5', 'Every message it signs has its own jti', () => {
    const jtis = services.flatMap((x) =>
      x.received
        .filter((m) => m.jws && typeof m.payload.jti === 'string')
        .map((m) => m.payload.jti),
    );
    if (jtis.length < 2) skip('fewer than two messages');
    ensure(new Set(jtis).size === jtis.length, 'two messages share a jti');
  });

  return r.report('client');
}
