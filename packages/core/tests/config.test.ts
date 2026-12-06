// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import { stringify } from 'yaml';
import {
  ConfigError,
  type Driver,
  type DriverRegistry,
  loadConfig,
  type MethodDescriptor,
} from '../src/index.js';

const base = {
  paid: false,
  euCertified: false,
  zkp: false,
  doubleBlind: false,
  label: 'l',
  hint: 'h',
};
const METHODS: Record<string, MethodDescriptor[]> = {
  eudi: [
    {
      id: 'av-app',
      assurance: 'verified',
      ...base,
      euCertified: true,
      zkp: true,
      doubleBlind: true,
    },
    { id: 'wallet', assurance: 'verified', ...base, euCertified: true },
  ],
  yoti: [
    { id: 'digital-id', assurance: 'verified', ...base, paid: true },
    { id: 'age-estimation', assurance: 'estimated', ...base, paid: true, euCertified: true },
  ],
};

function fakeDriver(id: string): Driver {
  return {
    id,
    methods: METHODS[id] ?? [],
    configure: async () => {},
    routes: () => {},
    start: async () => ({ kind: 'redirect', url: 'https://x.example', reference: 'r' }),
  };
}

const registry: DriverRegistry = new Map([
  ['eudi', () => fakeDriver('eudi')],
  ['yoti', () => fakeDriver('yoti')],
]);

const SECRET = Buffer.alloc(32, 7).toString('base64url');
const COORD = Buffer.alloc(32, 1).toString('base64url');
const SIGNING = JSON.stringify([
  { kty: 'EC', crv: 'P-256', x: COORD, y: COORD, d: COORD, kid: 'k1', state: 'active' },
]);
const ENV = {
  HERODES_ACME_SECRET: SECRET,
  HERODES_ACME_SIGNING_KEYS: SIGNING,
  HERODES_ACME_SMTP_URL: 'smtps://user:pass@mail.acme.example:465',
};

// biome-ignore lint/suspicious/noExplicitAny: test fixtures are edited freely
type Any = any;

/** The spec 8.1 example, with the placeholders filled in. */
function example(): Any {
  return {
    publicUrl: 'https://age.example.org',
    tenants: {
      acme: {
        operator: 'Acme Ltd',
        regulation:
          'EU rules on protecting minors online: the Digital Services Act and the proposed EU KIDS Act, which explicitly covers small providers',
        complaintContact: 'https://acme.example/contact',
        privacyUrl: 'https://acme.example/privacy',
        feedbackUrl: null,
        secretEnv: 'HERODES_ACME_SECRET',
        signingKeysEnv: 'HERODES_ACME_SIGNING_KEYS',
        smtp: { urlEnv: 'HERODES_ACME_SMTP_URL', from: 'age-check@acme.example' },
        reverifyDays: null,
        inactivityDays: 730,
        paidBlockDays: null,
        drivers: {
          eudi: {
            verifierUrl: 'http://verifier:8080',
            trustedListUrl: 'https://tl.example',
            clientCertEnv: 'HERODES_ACME_EUDI_CERT',
          },
          yoti: {
            sdkIdEnv: 'HERODES_ACME_YOTI_SDK_ID',
            keyEnv: 'HERODES_ACME_YOTI_KEY',
            costCap: { perDay: 20, perMonth: 300 },
          },
        },
        apps: {
          shop: {
            product: 'Acme Shop',
            maliciousCompliance: true,
            keys: [{ kid: 'shop-2026-12', jwk: { kty: 'EC', crv: 'P-256', x: COORD, y: COORD } }],
            returnUris: ['https://shop.acme.example/age/return'],
            defaultProfile: 'eu',
            profiles: {
              eu: {
                euCertifiedOnly: true,
                methods: ['eudi:av-app', 'eudi:wallet'],
                fallback: ['yoti:digital-id'],
              },
              'commercial-only': { methods: ['yoti:digital-id'] },
            },
          },
        },
      },
    },
  };
}

const load = (cfg: Any, env: Record<string, string | undefined> = ENV) =>
  loadConfig(stringify(cfg), env, registry);

function refuses(
  edit: (c: Any) => void,
  env: Record<string, string | undefined> = ENV,
): ConfigError {
  const cfg = example();
  edit(cfg);
  try {
    load(cfg, env);
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return e as ConfigError;
  }
  throw new Error('configuration was accepted');
}

const shop = (c: Any) => c.tenants.acme.apps.shop;

describe('loadConfig', () => {
  test('the spec 8.1 example loads, with defaults filled in', () => {
    const cfg = load(example());
    const acme = cfg.tenants.acme!;
    expect(acme.secret).toEqual(new Uint8Array(32).fill(7));
    expect(acme.signingKeys.keys[0]?.state).toBe('active');
    expect(acme.apps.shop?.rememberConfirmations).toBe(true);
    expect(cfg.timing).toEqual({
      tokenFloorMs: 150,
      tokenJitterMs: 50,
      lookupFloorMs: 250,
      lookupJitterMs: 50,
    });
    expect(cfg.derivation).toEqual({ concurrency: 2, queue: 16 });
  });

  test('inactivityDays defaults to 730 and accepts null', () => {
    const a = example();
    delete a.tenants.acme.inactivityDays;
    expect(load(a).tenants.acme?.inactivityDays).toBe(730);
    const b = example();
    b.tenants.acme.inactivityDays = null;
    expect(load(b).tenants.acme?.inactivityDays).toBeNull();
  });

  for (const field of ['regulation', 'complaintContact', 'operator', 'privacyUrl']) {
    test(`missing ${field} is refused`, () => {
      refuses((c) => delete c.tenants.acme[field]);
    });
  }

  test('two tenants may not name the same secret or signing keys variable (spec 2.3)', () => {
    const e = refuses((c) => {
      c.tenants.other = structuredClone(c.tenants.acme);
    });
    expect(e.message).toContain('same secret or signing keys variable');
  });

  test('privacyUrl and imprintUrl must be https; imprintUrl defaults to null', () => {
    refuses((c) => {
      c.tenants.acme.privacyUrl = 'http://acme.example/privacy';
    });
    refuses((c) => {
      c.tenants.acme.imprintUrl = 'acme.example/imprint';
    });
    expect(load(example()).tenants.acme?.imprintUrl).toBeNull();
    const b = example();
    b.tenants.acme.imprintUrl = 'https://acme.example/imprint';
    expect(load(b).tenants.acme?.imprintUrl).toBe('https://acme.example/imprint');
  });

  test('smtp is required, and its URL must be set and be smtp:// or smtps://', () => {
    refuses((c) => delete c.tenants.acme.smtp);
    refuses(() => {}, { ...ENV, HERODES_ACME_SMTP_URL: undefined });
    refuses(() => {}, { ...ENV, HERODES_ACME_SMTP_URL: 'https://mail.acme.example' });
    refuses(() => {}, { ...ENV, HERODES_ACME_SMTP_URL: 'not a url' });
    refuses(() => {}, { ...ENV, HERODES_ACME_SMTP_URL: 'smtp://mail.acme.example?logger=true' });
    expect(() =>
      load(example(), { ...ENV, HERODES_ACME_SMTP_URL: 'smtp://mailpit:1025?requireTLS=false' }),
    ).not.toThrow();
    expect(load(example()).tenants.acme?.smtpUrl).toBe(ENV.HERODES_ACME_SMTP_URL);
  });

  test('missing product is refused', () => {
    refuses((c) => delete shop(c).product);
  });

  test('an unset or wrong-sized secret is refused', () => {
    refuses(() => {}, { ...ENV, HERODES_ACME_SECRET: undefined });
    refuses(() => {}, { ...ENV, HERODES_ACME_SECRET: Buffer.alloc(31).toString('base64url') });
    refuses(() => {}, { ...ENV, HERODES_ACME_SECRET: 'not a secret' });
  });

  test('a standard base64 secret is accepted too', () => {
    expect(() =>
      load(example(), { ...ENV, HERODES_ACME_SECRET: Buffer.alloc(32, 9).toString('base64') }),
    ).not.toThrow();
  });

  test('signing keys: unset, none active, two active, or a public key only are refused', () => {
    const key = (state: string, kid: string, extra: Any = {}) => ({
      kty: 'EC',
      crv: 'P-256',
      x: COORD,
      y: COORD,
      d: COORD,
      kid,
      state,
      ...extra,
    });
    refuses(() => {}, { ...ENV, HERODES_ACME_SIGNING_KEYS: undefined });
    refuses(() => {}, { ...ENV, HERODES_ACME_SIGNING_KEYS: JSON.stringify([key('next', 'a')]) });
    refuses(() => {}, {
      ...ENV,
      HERODES_ACME_SIGNING_KEYS: JSON.stringify([key('active', 'a'), key('active', 'b')]),
    });
    refuses(() => {}, {
      ...ENV,
      HERODES_ACME_SIGNING_KEYS: JSON.stringify([{ ...key('active', 'a'), d: undefined }]),
    });
    refuses(() => {}, {
      ...ENV,
      HERODES_ACME_SIGNING_KEYS: JSON.stringify([key('active', 'a'), key('retired', 'b')]),
    });
    expect(() =>
      load(example(), {
        ...ENV,
        HERODES_ACME_SIGNING_KEYS: JSON.stringify([
          key('active', 'a'),
          key('next', 'b'),
          key('retired', 'c', { retiredAt: 1 }),
        ]),
      }),
    ).not.toThrow();
  });

  test('a paid method without costCap is refused', () => {
    refuses((c) => delete c.tenants.acme.drivers.yoti.costCap);
  });

  test('a driver with paid methods needs a costCap even when no profile uses them (spec 5.4)', () => {
    const e = refuses((c) => {
      delete c.tenants.acme.drivers.yoti.costCap;
      for (const p of Object.values(shop(c).profiles) as Any[]) {
        p.methods = p.methods.filter((m: string) => !m.startsWith('yoti:'));
        p.fallback = (p.fallback ?? []).filter((m: string) => !m.startsWith('yoti:'));
      }
      delete shop(c).profiles['commercial-only'];
    });
    expect(e.message).toContain('costCap');
  });

  test('rate limits default to the spec table and may be overridden', () => {
    const loaded = load(example());
    expect(loaded.rateLimits.clientPerMinute).toBe(60);
    expect(loaded.rateLimits.codesPerAddressPerHour).toBe(3);
    const cfg = example();
    cfg.rateLimits = { parPerMinute: 100 };
    const edited = load(cfg);
    expect(edited.rateLimits.parPerMinute).toBe(100);
    expect(edited.rateLimits.startPer10Minutes).toBe(10);
    refuses((c) => {
      c.rateLimits = { clientPerMinute: 0 };
    });
    refuses((c) => {
      c.rateLimits = { perFortnight: 3 };
    });
  });

  test('euCertifiedOnly refuses a non-certified or estimated method in methods, not in fallback', () => {
    refuses((c) => shop(c).profiles.eu.methods.push('yoti:digital-id'));
    refuses((c) => shop(c).profiles.eu.methods.push('yoti:age-estimation'));
    const cfg = example();
    shop(cfg).profiles.eu.fallback = ['yoti:digital-id', 'yoti:age-estimation'];
    expect(() => load(cfg)).not.toThrow();
  });

  test('zkpOnly refuses a method that is not a zero-knowledge proof', () => {
    refuses((c) => {
      shop(c).profiles.eu.zkpOnly = true;
    });
    const cfg = example();
    shop(cfg).profiles.eu = {
      zkpOnly: true,
      methods: ['eudi:av-app'],
      fallback: ['yoti:digital-id'],
    };
    expect(() => load(cfg)).not.toThrow();
  });

  test('doubleBlindOnly refuses a method that is not double-blind', () => {
    refuses((c) => {
      shop(c).profiles.eu.doubleBlindOnly = true;
    });
    const cfg = example();
    shop(cfg).profiles.eu = { doubleBlindOnly: true, methods: ['eudi:av-app'] };
    expect(() => load(cfg)).not.toThrow();
  });

  test('rememberConfirmations: false is kept', () => {
    const cfg = example();
    shop(cfg).rememberConfirmations = false;
    expect(load(cfg).tenants.acme?.apps.shop?.rememberConfirmations).toBe(false);
  });

  test('an unknown driver or method is refused', () => {
    refuses((c) => {
      c.tenants.acme.drivers.didit = {};
    });
    refuses((c) => shop(c).profiles['commercial-only'].methods.push('yoti:nope'));
    refuses((c) => shop(c).profiles['commercial-only'].methods.push('didit:id-document'));
  });

  test('a method of a driver the tenant does not configure is refused', () => {
    refuses((c) => delete c.tenants.acme.drivers.eudi);
  });

  test('return URIs must be absolute https (http on loopback), without fragment, at most 512 characters', () => {
    refuses((c) => shop(c).returnUris.push('http://shop.acme.example/age/return'));
    refuses((c) => shop(c).returnUris.push('/age/return'));
    refuses((c) => shop(c).returnUris.push('http://localhost.example/age/return'));
    // Plain http only on a loopback host, for an app in local development.
    const local = example();
    shop(local).returnUris.push('http://127.0.0.1:3000/return', 'http://localhost:3000/return');
    expect(() => load(local)).not.toThrow();
    refuses((c) => shop(c).returnUris.push('https://shop.acme.example/r#x'));
    const at512 = `https://shop.acme.example/${'a'.repeat(512 - 26)}`;
    expect(at512.length).toBe(512);
    const ok = example();
    shop(ok).returnUris.push(at512);
    expect(() => load(ok)).not.toThrow();
    refuses((c) => shop(c).returnUris.push(`${at512}a`));
  });

  test('tenant, app, method and profile names outside their patterns are refused', () => {
    refuses((c) => {
      c.tenants.ACME = c.tenants.acme;
      delete c.tenants.acme;
    });
    refuses((c) => {
      c.tenants.acme.apps.Shop = shop(c);
      delete c.tenants.acme.apps.shop;
    });
    refuses((c) => {
      shop(c).profiles['a-profile-name-that-is-too-long'] = { methods: ['eudi:av-app'] };
    });
    refuses((c) => shop(c).profiles.eu.methods.push('eudi:a-method-name-longer-than-19'));
    refuses((c) => shop(c).profiles.eu.methods.push('EUDI:wallet'));
  });

  test('the default profile must exist', () => {
    refuses((c) => {
      shop(c).defaultProfile = 'nope';
    });
  });

  test('an app key with a private part is refused', () => {
    refuses((c) => {
      shop(c).keys[0].jwk.d = COORD;
    });
  });

  test('unknown fields and invalid YAML are refused', () => {
    refuses((c) => {
      c.tenants.acme.colour = 'red';
    });
    expect(() => loadConfig('publicUrl: [', ENV, registry)).toThrow(ConfigError);
  });

  test('error messages carry no configuration or environment value', () => {
    const cases: Array<[(c: Any) => void, Record<string, string | undefined>?]> = [
      [(c) => shop(c).returnUris.push('https://shop.acme.example/secret-path#frag')],
      [(c) => shop(c).profiles.eu.methods.push('yoti:digital-id')],
      [(c) => delete c.tenants.acme.regulation],
      [() => {}, { ...ENV, HERODES_ACME_SECRET: 'c2VjcmV0LXZhbHVlLXRoYXQtaXMtd3Jvbmc' }],
      [() => {}, { ...ENV, HERODES_ACME_SMTP_URL: 'https://user:c2VjcmV0@mail.acme.example' }],
    ];
    for (const [edit, env] of cases) {
      const msg = refuses(edit, env).message;
      for (const v of ['acme', 'shop', 'secret-path', 'digital-id', 'yoti', 'Acme', 'c2VjcmV0']) {
        expect(msg).not.toContain(v);
      }
    }
  });
});
