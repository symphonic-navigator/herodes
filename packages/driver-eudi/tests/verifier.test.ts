// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Task 9.1: the verifier client against the recorded mock.

import { describe, expect, test } from 'bun:test';
import { CborTag, decodeCbor } from '../src/cbor.js';
import { dcqlQuery } from '../src/dcql.js';
import {
  ageOver18,
  createPresentation,
  fetchResult,
  newNonce,
  type Presentation,
  type PresentationResult,
  VerifierUnavailable,
} from '../src/verifier.js';
import { deviceResponse, encodeCbor, m } from './cbor-encode.js';
import { VerifierMock } from './verifier-mock.js';

const TEMPLATE =
  'https://age.example.org/t/acme/drivers/eudi/return?ref=r&response_code={RESPONSE_CODE}';

function setup() {
  const mock = new VerifierMock();
  const cfg = { url: mock.url, fetch: mock.fetch };
  return { mock, cfg };
}

describe('DCQL query', () => {
  test('asks for exactly one claim, age_over_18, from the AV attestation or the PID', () => {
    for (const [method, docType] of [
      ['av-app', 'eu.europa.ec.av.1'],
      ['wallet', 'eu.europa.ec.eudi.pid.1'],
    ] as const) {
      const q = dcqlQuery(method);
      expect(q.credentials).toHaveLength(1);
      const c = q.credentials[0];
      expect(c.format).toBe('mso_mdoc');
      expect(c.meta.doctype_value).toBe(docType);
      expect(c.claims).toEqual([{ path: [docType, 'age_over_18'], intent_to_retain: false }]);
    }
  });
});

describe('createPresentation', () => {
  test('sends the DCQL query and nonce, and builds the wallet link from client_id and request_uri', async () => {
    const { mock, cfg } = setup();
    const nonce = newNonce();
    const p = await createPresentation(cfg, { method: 'av-app', nonce, scheme: 'openid4vp' });
    const tx = mock.transactions[0]!;
    expect(p.transactionId).toBe(tx.id);
    expect(tx.body.nonce).toBe(nonce);
    expect(tx.body.dcql_query).toEqual(dcqlQuery('av-app'));
    expect(tx.body.response_mode).toBe('direct_post');
    expect(tx.body.issuer_chain).toBeUndefined();
    expect(tx.template).toBeUndefined();
    const link = new URL(p.link);
    expect(link.protocol).toBe('openid4vp:');
    expect(link.searchParams.get('request_uri')).toBe(tx.requestUri);
    expect(link.searchParams.get('client_id')).toBe('x509_san_dns:age.example.org');
    expect(Buffer.from(nonce, 'base64url')).toHaveLength(32);
  });

  test('same-device carries the redirect template; one without {RESPONSE_CODE} is refused before the call', async () => {
    const { mock, cfg } = setup();
    await createPresentation(cfg, {
      method: 'wallet',
      nonce: newNonce(),
      scheme: 'openid4vp',
      redirectTemplate: TEMPLATE,
    });
    expect(mock.transactions[0]!.template).toBe(TEMPLATE);
    await expect(
      createPresentation(cfg, {
        method: 'wallet',
        nonce: newNonce(),
        scheme: 'openid4vp',
        redirectTemplate: 'https://age.example.org/return',
      }),
    ).rejects.toThrow(TypeError);
    expect(mock.transactions).toHaveLength(1);
  });

  test('an unreachable or misbehaving sidecar is VerifierUnavailable', async () => {
    const { mock, cfg } = setup();
    mock.down = true;
    await expect(
      createPresentation(cfg, { method: 'av-app', nonce: newNonce(), scheme: 'openid4vp' }),
    ).rejects.toThrow(VerifierUnavailable);
    const odd = {
      url: mock.url,
      fetch: (async () =>
        Response.json({
          transaction_id: 'x',
          client_id: 'c',
          request_uri: 'javascript:alert(1)',
        })) as unknown as typeof fetch,
    };
    await expect(
      createPresentation(odd, { method: 'av-app', nonce: newNonce(), scheme: 'openid4vp' }),
    ).rejects.toThrow(VerifierUnavailable);
  });
});

describe('fetchResult', () => {
  async function cross(method: 'av-app' | 'wallet' = 'av-app') {
    const s = setup();
    const p = await createPresentation(s.cfg, { method, nonce: newNonce(), scheme: 'openid4vp' });
    return { ...s, p };
  }

  test('pending until the wallet answers; then adult or not_adult', async () => {
    for (const [value, expected] of [
      [true, 'adult'],
      [false, 'not_adult'],
    ] as const) {
      const { mock, cfg, p } = await cross();
      expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe('pending');
      expect(mock.present(p.link, { ageOver18: value }).accepted).toBe(true);
      expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe(expected);
    }
  });

  test('wallet method reads the PID namespace', async () => {
    const { mock, cfg, p } = await cross('wallet');
    mock.present(p.link, { ageOver18: true });
    expect(await fetchResult(cfg, 'wallet', p.transactionId)).toBe('adult');
  });

  test('nonce or audience mismatch: the sidecar refuses the presentation, nothing is ever adult (S4)', async () => {
    const { mock, cfg, p } = await cross();
    expect(mock.present(p.link, { ageOver18: true, nonce: newNonce() }).accepted).toBe(false);
    expect(
      mock.present(p.link, { ageOver18: true, audience: 'x509_san_dns:evil.example' }).accepted,
    ).toBe(false);
    expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe('pending');
  });

  test('same-device: the result is read only with the response_code', async () => {
    const { mock, cfg } = setup();
    const p = await createPresentation(cfg, {
      method: 'av-app',
      nonce: newNonce(),
      scheme: 'openid4vp',
      redirectTemplate: TEMPLATE,
    });
    const { redirectUri } = mock.present(p.link, { ageOver18: true });
    const code = new URL(redirectUri!).searchParams.get('response_code')!;
    expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe('pending');
    expect(await fetchResult(cfg, 'av-app', p.transactionId, 'wrong-code')).toBe('pending');
    expect(await fetchResult(cfg, 'av-app', p.transactionId, code)).toBe('adult');
  });

  test('failed: unknown transaction, wallet error, always-accept sidecar, malformed or ambiguous answers', async () => {
    const cases: Array<Parameters<VerifierMock['present']>[1]> = [
      { error: 'access_denied' },
      { ageOver18: 'yes' },
      { ageOver18: 1 },
      {},
      { ageOver18: true, documents: 2 },
      { ageOver18: true, docType: 'org.iso.18013.5.1.mDL' },
      { raw: { vp_token: { age: ['%%%'] } } },
      { raw: { vp_token: { age: [] } } },
      { raw: { vp_token: { other: ['x'] } } },
      { raw: { vp_token: 'x' } },
      { raw: {} },
    ];
    for (const answer of cases) {
      const { mock, cfg, p } = await cross();
      mock.present(p.link, answer);
      expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe('failed');
    }
    const { mock, cfg, p } = await cross();
    mock.alwaysAccept = true;
    mock.present(p.link, { ageOver18: true });
    expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe('failed');
    expect(await fetchResult(cfg, 'av-app', 'unknown-tx')).toBe('failed');
  });

  test('extra elements the wallet disclosed are ignored; a duplicate age_over_18 is failed', async () => {
    const { mock, cfg, p } = await cross();
    mock.present(p.link, { ageOver18: true, extra: { birth_date: '1970-01-01' } });
    expect(await fetchResult(cfg, 'av-app', p.transactionId)).toBe('adult');
    const twice = deviceResponse({
      docType: 'eu.europa.ec.av.1',
      namespace: 'eu.europa.ec.av.1',
      ageOver18: true,
      extra: { age_over_18: true },
    });
    expect(ageOver18(twice, 'av-app')).toBeNull();
  });

  test('a sidecar that cannot be reached throws, so the caller asks again', async () => {
    const { mock, cfg, p } = await cross();
    mock.down = true;
    await expect(fetchResult(cfg, 'av-app', p.transactionId)).rejects.toThrow(VerifierUnavailable);
  });

  test('the module returns no presentation: only the four results', () => {
    // A compile-time check: the result type admits nothing else.
    const results: PresentationResult[] = ['adult', 'not_adult', 'pending', 'failed'];
    const p: Presentation = { transactionId: 't', link: 'l' };
    expect(Object.keys(p).sort()).toEqual(['link', 'transactionId']);
    expect(results).toHaveLength(4);
  });
});

describe('cbor', () => {
  test('round-trips the shapes a DeviceResponse uses, and refuses malformed input', () => {
    const v = m({
      a: [1, -2, 'x', new Uint8Array([1, 2]), true, null],
      b: new CborTag(24, new Uint8Array([0xf5])),
    });
    const back = decodeCbor(encodeCbor(v)) as Map<unknown, unknown>;
    expect(back.get('a')).toEqual([1, -2, 'x', new Uint8Array([1, 2]), true, null]);
    expect((back.get('b') as CborTag).tag).toBe(24);
    expect(() => decodeCbor(Uint8Array.of(0x82, 0x01))).toThrow(); // truncated array
    expect(() => decodeCbor(Uint8Array.of(0x01, 0x02))).toThrow(); // trailing bytes
    expect(() => decodeCbor(Uint8Array.of(0xa2, 0x01, 0x01, 0x01, 0x02))).toThrow(); // duplicate key
    expect(() =>
      decodeCbor(Uint8Array.of(0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)),
    ).toThrow();
    const deep = new Uint8Array(100).fill(0x81);
    expect(() => decodeCbor(deep)).toThrow();
    // indefinite-length array and text
    expect(decodeCbor(Uint8Array.of(0x9f, 0x01, 0x02, 0xff))).toEqual([1, 2]);
    expect(decodeCbor(Uint8Array.of(0x7f, 0x61, 0x61, 0x61, 0x62, 0xff))).toBe('ab');
    expect(decodeCbor(Uint8Array.of(0xf9, 0x3c, 0x00))).toBe(1);
  });
});
