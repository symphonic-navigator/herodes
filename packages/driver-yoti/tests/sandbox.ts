// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Checks the yoti driver against Yoti's real sandbox (manual workflow
// .github/workflows/sandbox-commercial.yml). CI only runs the provider mock,
// whose shapes come from Yoti's documentation; this run checks them against
// the real service and writes what Yoti answered to `recorded/yoti/` (an
// artifact of the workflow) so the fixtures can be replaced by recordings.
//
// Without a person, nothing completes: it checks that a session of each
// method is created with threshold 18 of type OVER, that the hand-over URL
// is Yoti's, and that the result of an untouched session is pending, has
// the documented fields, and carries no age but the threshold.
//
//   YOTI_SDK_ID=… YOTI_API_KEY=… YOTI_NOTIFICATION_KEY="$(cat yoti.pem)" \
//   [YOTI_API_URL=…] [YOTI_SERVICE_URL=…] bun packages/driver-yoti/tests/sandbox.ts
//
// Skips (exit 0) when the secrets are not set.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DriverContext } from '@herodes/core';
import { verdictOf, YotiDriver } from '../src/index.js';

const env = process.env;
if (!env.YOTI_SDK_ID || !env.YOTI_API_KEY || !env.YOTI_NOTIFICATION_KEY) {
  console.log('skip: YOTI_SDK_ID, YOTI_API_KEY and YOTI_NOTIFICATION_KEY are not all set');
  process.exit(0);
}

const OUT = join(process.cwd(), 'recorded', 'yoti');
mkdirSync(OUT, { recursive: true });
let failures = 0;
function check(name: string, ok: boolean): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failures++;
}

const apiUrl = env.YOTI_API_URL || 'https://age.yoti.com/api/v1';
const serviceUrl = env.YOTI_SERVICE_URL || 'https://age.yoti.com';
const ctx: DriverContext = {
  tenant: 'sandbox',
  clock: { now: () => Date.now() },
  publicUrl: (p) => `https://age.example.org/t/sandbox/drivers/yoti${p}`,
  attemptOf: async () => null,
  report: async () => {},
};
// Records every answer the driver reads.
const recording: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await fetch(input, init);
  const url = new URL(typeof input === 'string' ? input : input.toString());
  const name = `${init?.method ?? 'GET'}${url.pathname.replace(/[0-9a-f-]{36}/g, '{id}').replace(/\//g, '_')}.json`;
  writeFileSync(join(OUT, name), `${await res.clone().text()}\n`);
  return res;
}) as typeof fetch;

const driver = new YotiDriver(env, recording);
await driver.configure(
  {
    sdkIdEnv: 'YOTI_SDK_ID',
    keyEnv: 'YOTI_API_KEY',
    notificationKeyEnv: 'YOTI_NOTIFICATION_KEY',
    apiUrl,
    serviceUrl,
  },
  ctx,
);
check('configuration accepted (SDK id, key, notification key)', true);

const headers = {
  authorization: `Bearer ${env.YOTI_API_KEY}`,
  'yoti-sdk-id': env.YOTI_SDK_ID,
  accept: 'application/json',
};
for (const method of ['digital-id', 'age-estimation', 'id-document'] as const) {
  let h: Awaited<ReturnType<YotiDriver['start']>>;
  try {
    h = await driver.start(
      {
        tenant: 'sandbox',
        returnUrl: 'https://age.example.org/t/sandbox/f/return',
        requires: { zkp: false, doubleBlind: false },
      },
      method,
    );
  } catch {
    check(`${method}: session created`, false);
    continue;
  }
  check(`${method}: session created`, h.kind === 'redirect');
  if (h.kind !== 'redirect') continue;
  const url = new URL(h.url);
  const session = url.searchParams.get('sessionId') ?? '';
  check(`${method}: hand-over goes to Yoti`, url.href.startsWith(serviceUrl) && session !== '');
  const res = await recording(`${apiUrl}/sessions/${session}/result`, { headers });
  check(`${method}: result readable`, res.ok);
  if (!res.ok) continue;
  const r = (await res.json()) as Record<string, unknown>;
  check(`${method}: type OVER`, r.type === 'OVER');
  check(`${method}: untouched session is pending`, verdictOf(r, h.reference, method) === 'pending');
  check(`${method}: reference_id is ours`, r.reference_id === h.reference);
  check(
    `${method}: no age but the threshold`,
    r.age === undefined || r.age === null || r.age === 18,
  );
  check(
    `${method}: no evidence fields`,
    !['date_of_birth', 'full_name', 'given_names', 'family_name', 'document'].some((k) => k in r),
  );
  console.log(`     ${method}: result fields: ${Object.keys(r).sort().join(', ')}`);
  driver.cancel(h.reference);
}

if (failures > 0) {
  console.log(`${failures} check(s) failed; Yoti's answers are in recorded/yoti/`);
  process.exit(1);
}
console.log("all checks passed; Yoti's answers are in recorded/yoti/");
