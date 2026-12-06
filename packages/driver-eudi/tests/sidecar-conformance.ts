// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Checks the driver's verifier client against the real sidecar image
// (manual workflow .github/workflows/conformance-eudi.yml). Without a wallet
// nothing can be presented, so it checks what the recorded mock assumes:
// both transaction kinds start, their answers have the recorded shape, an
// unanswered transaction is pending (400), an unknown one is failed (404),
// and a same-device transaction is not readable without its response code.
//
//   EUDI_VERIFIER_URL=http://127.0.0.1:8080 bun packages/driver-eudi/tests/sidecar-conformance.ts

import { createPresentation, fetchResult, newNonce } from '../src/verifier.js';

const url = process.env.EUDI_VERIFIER_URL ?? 'http://127.0.0.1:8080';
const cfg = { url, timeoutMs: 20_000 };
let failures = 0;

function check(name: string, ok: boolean): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failures++;
}

for (const method of ['av-app', 'wallet'] as const) {
  const cross = await createPresentation(cfg, { method, nonce: newNonce(), scheme: 'openid4vp' });
  check(`${method}: cross-device transaction starts`, cross.transactionId.length > 0);
  const link = new URL(cross.link);
  check(
    `${method}: link carries client_id and request_uri`,
    !!link.searchParams.get('client_id') && !!link.searchParams.get('request_uri'),
  );
  check(
    `${method}: unanswered transaction is pending`,
    (await fetchResult(cfg, method, cross.transactionId)) === 'pending',
  );

  const same = await createPresentation(cfg, {
    method,
    nonce: newNonce(),
    scheme: 'openid4vp',
    redirectTemplate:
      'https://age.example.org/t/acme/drivers/eudi/return?ref=AAAAAAAAAAAAAAAAAAAAAA&response_code={RESPONSE_CODE}',
  });
  check(`${method}: same-device transaction starts`, same.transactionId.length > 0);
  check(
    `${method}: same-device without code is pending`,
    (await fetchResult(cfg, method, same.transactionId)) === 'pending',
  );
  check(
    `${method}: same-device with a wrong code is pending`,
    (await fetchResult(cfg, method, same.transactionId, 'wrong')) === 'pending',
  );
}
check(
  'unknown transaction is failed',
  (await fetchResult(cfg, 'av-app', 'unknown-transaction')) === 'failed',
);

if (failures > 0) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all checks passed');
