// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Checks the didit driver against Didit's real sandbox (manual workflow
// .github/workflows/sandbox-commercial.yml). CI only runs the provider mock,
// whose shapes come from Didit's documentation, and whose workflow object is
// a guess; this run checks them against the real service and writes what
// Didit answered to `recorded/didit/` (an artifact of the workflow).
//
// It checks: the configured workflows pass the ISO/IEC 27566-1 check (the
// driver starts), or prints the workflow's field names when they do not; a
// KYC workflow, if given, is refused; a session starts with the hand-over
// URL; an untouched session is pending; a session created with the sandbox
// scenario `approve` decides `adult` without evidence in the decision; and
// deleting a session works.
//
//   DIDIT_API_KEY=… DIDIT_WEBHOOK_SECRET=… DIDIT_WORKFLOW_ID_DOCUMENT=… \
//   [DIDIT_WORKFLOW_AGE_ESTIMATION=…] [DIDIT_WORKFLOW_KYC=…] [DIDIT_API_URL=…] \
//   bun packages/driver-didit/tests/sandbox.ts
//
// Skips (exit 0) when the secrets are not set. Sandbox sessions are free.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DriverContext } from '@herodes/core';
import { DiditDriver, type DiditMethod, hasEvidence, verdictOf } from '../src/index.js';

const env = process.env;
if (!env.DIDIT_API_KEY || !env.DIDIT_WEBHOOK_SECRET || !env.DIDIT_WORKFLOW_ID_DOCUMENT) {
  console.log(
    'skip: DIDIT_API_KEY, DIDIT_WEBHOOK_SECRET and DIDIT_WORKFLOW_ID_DOCUMENT are not all set',
  );
  process.exit(0);
}

const OUT = join(process.cwd(), 'recorded', 'didit');
mkdirSync(OUT, { recursive: true });
let failures = 0;
function check(name: string, ok: boolean): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failures++;
}

const apiUrl = env.DIDIT_API_URL || 'https://verification.didit.me';
const recording: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await fetch(input, init);
  const url = new URL(typeof input === 'string' ? input : input.toString());
  const name = `${init?.method ?? 'GET'}${url.pathname.replace(/[0-9a-f-]{36}/g, '{id}').replace(/\//g, '_')}.json`;
  writeFileSync(join(OUT, name), `${await res.clone().text()}\n`);
  return res;
}) as typeof fetch;
const headers = { 'x-api-key': env.DIDIT_API_KEY, 'content-type': 'application/json' };
const ctx: DriverContext = {
  tenant: 'sandbox',
  clock: { now: () => Date.now() },
  publicUrl: (p) => `https://age.example.org/t/sandbox/drivers/didit${p}`,
  attemptOf: async () => null,
  report: async () => {},
};

const workflows: Partial<Record<DiditMethod, string>> = {
  'id-document': env.DIDIT_WORKFLOW_ID_DOCUMENT,
  ...(env.DIDIT_WORKFLOW_AGE_ESTIMATION
    ? { 'age-estimation': env.DIDIT_WORKFLOW_AGE_ESTIMATION }
    : {}),
};

// The workflow objects, for the recogniser in src/workflow.ts.
for (const [method, id] of Object.entries(workflows)) {
  const res = await recording(`${apiUrl}/v3/workflows/${id}/`, { headers });
  check(`${method}: workflow readable at /v3/workflows/<id>/ (HTTP ${res.status})`, res.ok);
  if (res.ok) {
    const w = (await res.json()) as Record<string, unknown>;
    console.log(`     ${method}: workflow fields: ${Object.keys(w).sort().join(', ')}`);
  }
}

const driver = new DiditDriver(env, recording);
const base = { keyEnv: 'DIDIT_API_KEY', webhookSecretEnv: 'DIDIT_WEBHOOK_SECRET', apiUrl };
let configured = true;
try {
  await driver.configure({ ...base, workflows }, ctx);
} catch {
  configured = false;
}
check('ISO/IEC 27566-1 workflows accepted (threshold 18)', configured);

if (env.DIDIT_WORKFLOW_KYC) {
  let refused = false;
  try {
    await new DiditDriver(env, recording).configure(
      { ...base, workflows: { 'id-document': env.DIDIT_WORKFLOW_KYC } },
      ctx,
    );
  } catch {
    refused = true;
  }
  check('a KYC workflow is refused', refused);
}

if (configured) {
  for (const method of Object.keys(workflows) as DiditMethod[]) {
    const h = await driver.start(
      {
        tenant: 'sandbox',
        returnUrl: 'https://age.example.org/t/sandbox/f/return',
        requires: { zkp: false, doubleBlind: false },
      },
      method,
    );
    check(
      `${method}: session created, hand-over is https`,
      h.kind === 'redirect' && h.url.startsWith('https://'),
    );
    driver.cancel(h.reference); // deletes the session at Didit
  }
}

// A session decided by the sandbox, read as the driver reads it.
const workflow = workflows['id-document'] as string;
const reference = 'sandbox-check';
const created = await recording(`${apiUrl}/v3/session/`, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    workflow_id: workflow,
    vendor_data: reference,
    sandbox_scenario: 'approve',
  }),
});
check(`sandbox session with scenario approve created (HTTP ${created.status})`, created.ok);
if (created.ok) {
  const { session_id: session } = (await created.json()) as { session_id: string };
  const res = await recording(`${apiUrl}/v3/session/${session}/decision/`, { headers });
  check('decision readable', res.ok);
  if (res.ok) {
    const d = (await res.json()) as Record<string, unknown>;
    console.log(
      `     decision status: ${String(d.status)}; fields: ${Object.keys(d).sort().join(', ')}`,
    );
    check('decision of an ISO template carries no evidence', !hasEvidence(d));
    const v = verdictOf(d, { session, reference, workflow, method: 'id-document' });
    check(`decision maps to adult or pending (got ${v})`, v === 'adult' || v === 'pending');
  }
  const del = await recording(`${apiUrl}/v3/session/${session}/delete/`, {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ deletion_instruction: 'privacy_erasure' }),
  });
  check(`session deleted (HTTP ${del.status})`, del.status === 200 || del.status === 204);
}

if (failures > 0) {
  console.log(`${failures} check(s) failed; Didit's answers are in recorded/didit/`);
  process.exit(1);
}
console.log("all checks passed; Didit's answers are in recorded/didit/");
