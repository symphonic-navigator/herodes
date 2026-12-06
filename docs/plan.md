# Herodes v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Status: draft for Chris's approval, 2026-12-06 · Implements `docs/spec.md` and `spec/dac-v1.md` · Nothing is built before Chris approves this plan (brief 8).

**Goal:** Build Herodes v1 as specified: the DAC v1 contract with schemas, vectors and conformance suite, the reference client, the server with hosted pages, the drivers `mock`, `eudi`, `yoti` and `didit`, and the Tidesson "product" shape for CI, images and the Komodo stack.

**Architecture:** A pnpm/turbo TypeScript monorepo. The server is a Hono app run by Bun and bundled into one file, as in afuera. MongoDB holds encrypted records, cost counters and aggregate statistics; Redis without persistence holds every short-lived thing. Format code (derivation, record, flow sealing) exists once in `packages/formats` with versioned vectors; the flow logic in `packages/core` is framework-free and knows drivers only through the `Driver` interface; `apps/server` composes it, serves pages and runs the CLI.

**Tech Stack:** Bun 1.4.x (server, `bun test`), Node 26 (tooling, Playwright), pnpm 10, turbo, biome, TypeScript strict; Hono, `mongodb`, `ioredis` (as afuera); `jose` (JWS, JWK), `@noble/ciphers` and `@noble/hashes`, `node:crypto` `argon2()` (Argon2id; `hash-wasm` as a test cross-check, spike 1C); `ajv` (JSON Schema for DAC messages and the config file), `yaml`; React with `react-dom/server` for server-rendered pages, Tailwind CSS compiled at build time; `qrcode` (SVG on the server); `nodemailer` for SMTP; Playwright for e2e. Exact versions are pinned when a task adds them (current release at that moment, no ranges) and locked by `pnpm-lock.yaml`.

**Spec:** `docs/spec.md` (service), `spec/dac-v1.md` (contract), `docs/copy.md` (text), `PROJECT-BRIEF.md` (reasons). The executor reads all four. The reference for repository shape and operations is `scai-ngo/afuera`.

## Global Constraints

- Zero knowledge of evidence: no date of birth, document, face image or raw wallet presentation is stored, logged or passed to the core. The driver API types make it impossible (spec 6.3).
- Zero logging (S7): `logStatic` / `logError` from `apps/server/src/log.ts` only; no paths, queries, headers, bodies, client addresses, identifiers, codes, provider references or error messages. The no-leak test stays green from the moment it exists.
- One bit out: an app learns `confirmed` or `not_confirmed` and nothing else, by no observable channel (DAC 1, 6).
- Nothing readable in browser URLs: only `request_uri` and `code` handles (DAC 1.2, M3).
- Tenant separation: no function takes two tenants; collections `records_<tenant>`, Redis prefix per tenant (spec 2.3).
- Formats change only with a version byte and regenerated vectors (`bun run scripts/generate-format-vectors.ts`, `bun run scripts/generate-dac-vectors.ts`), never a silent edit.
- The real host name never appears in the repository: use `age.example.org`.
- Secrets and signing keys come from the environment only; the config file names environment variables.
- Fail closed at start: invalid config, a paid driver without `costCap`, a profile violating `euCertifiedOnly` / `zkpOnly` → the server refuses to start.
- Hosted pages: CSP exactly as spec 7.1, no third-party anything, no "Herodes" in any page, title or mail, copy from `docs/copy.md`.
- Licenses: `spec/`, `packages/dac-client`, `packages/dac-conformance`, `apps/example-app` MIT; everything else AGPL-3.0-or-later; SPDX header in every source file.
- All code, comments, docs and UI text in English. Discussion with Chris in German.
- Tidesson product shape: `version.txt` holds the next version (`0.1.0`), images `ghcr.io/symphonic-navigator/herodes`, `:latest` only on `vX.Y.Z`, `:prerelease` on every version tag, cosign keyless, actions by SHA, base images by digest. Merging, tagging and deploying are Chris's.

## Review Focus

Inputs and conditions the spec implies but does not spell out, most likely to bite first. Each has its test in the owning task.

1. **Race between webhook and browser return.** The provider's webhook may arrive before, after, or (for wallets) long after the browser comes back. Expected: the waiting page shows until the deposited outcome exists, then the flow ends; the outcome is applied exactly once whichever comes first. Test in Task 5.6 (`webhook before return`, `return before webhook`, `duplicate webhook`).
2. **Back button, second tab, reload after the end.** A person reloads `start`, opens the flow in two tabs, or presses back after being sent to the app. Expected: a used `request_uri` shows "link no longer valid" and never redirects; a finished flow issues no second code. Test in Task 5.4 and e2e Task 6.3.
3. **Redis restart mid-flow.** Every pushed request, code, flow and replay entry is gone. Expected: the browser sees "link no longer valid" or the start of a new flow, the app's redemption fails with `invalid_request`, nothing crashes, nothing is half-written to MongoDB. Test in Task 5.6 (`flush redis mid-flow`).
4. **Subjects at the edges.** Upper-case, surrounding whitespace, non-ASCII addresses (`ÄRGER@example.org`), the dotted capital I, 320-byte limit, `email:` with an empty value, a provider named `email` or `account`. Expected: normalisation uses locale-independent `toLowerCase()` exactly as DAC 3, over-long or malformed subjects are `invalid_request`, and client and server agree byte for byte through shared vectors. Test in Task 2.1 vectors and Task 3.1.
5. **Window boundaries.** A cost-cap day or month that rolls over during a flow, a block that ends during the not-confirmed page, `x` landing exactly on midnight UTC, clocks 30 s apart. Expected: windows in UTC, counted at session creation; a flow already past method choice finishes; skew tolerance 30 s both ways. Test in Task 4.2 (`expiry day bucket`), Task 7.2 (`cap window rollover`), Task 3.2 (`skew`).

---

## How the work is cut

Eleven milestones. Each is one pull request against `master` that ends green in CI and leaves the repository in a working state; Chris merges. Milestones 1 (spikes) and 2 to 4 can run in parallel; everything after 4 runs in order, except that 9 and 10 wait for their spike findings and Chris's answers.

| # | Milestone | Depends on | Outcome you can see |
|---|---|---|---|
| 0 | Repository and Tidesson shape | — | CI green; image `:master` with `/healthz`, `/api/version` |
| 1 | Spikes (findings only) | — | `docs/findings/*.md`, each sent to Chris |
| 2 | DAC contract artifacts | 0 | Schemas and vectors in `spec/v1/` |
| 3 | Reference client | 2 | `@herodes/dac-client` passes all vectors |
| 4 | Formats | 0 | `@herodes/formats` with vectors |
| 5 | Core and DAC API with the mock driver | 3, 4 | A full flow end to end with the mock driver, server to server |
| 6 | Hosted pages and the browser flow | 5 | e2e: blocking page → email code → method → return |
| 7 | Abuse, cost, deletion, statistics, CLI | 6 | Rate limits, blocks, cost cap, delete page, `herodes` CLI |
| 8 | Conformance suite and example app | 7 | `dac-conformance` green against Herodes and the client |
| 9 | `eudi` driver and sidecar | 7, spike 1A | Wallet and EU app via the verifier sidecar |
| 10 | `yoti` and `didit` drivers | 7, spike 1B | Commercial hosted flows with webhooks |
| 11 | Stack, docs, review, first release | 8, 9, 10 | Staging deploy; `v0.1.0` ready for Chris's tag |

Staging: from milestone 6 on, Chris can tag `v0.1.0-pre.N` on a merge commit to get a `:prerelease` image for the staging stack (milestone 11 adds the stack file; until then staging is optional).

## File structure

```
.github/workflows/ci.yml, docker.yml, conformance-eudi.yml (manual)
.github/dependabot.yml
Dockerfile  .dockerignore  compose.yaml  compose.build.yaml  .env.example  .envrc
mise.toml  package.json  pnpm-workspace.yaml  turbo.json  biome.json  tsconfig.base.json
version.txt  CHANGELOG.md  CLAUDE.md  README.md
scripts/generate-dac-vectors.ts         DAC vectors (MIT)
scripts/generate-format-vectors.ts      record/derivation/flow vectors (AGPL)
spec/dac-v1.md  spec/v1/schemas/*.schema.json  spec/v1/vectors/*.json
packages/dac-client/src/{index,subjects,sign,answer,jti,gate,cli}.ts
packages/dac-conformance/src/{index,service,client,timing}.ts
packages/formats/src/{index,input,derive,record,expiry,flow,bytes}.ts  packages/formats/vectors/v1/*.json
packages/core/src/config/{schema.json,load,types}.ts
packages/core/src/{tenant,keys,answers,par,flow,codes,email,records,profiles,costcap,ratelimit,semaphore,blocks,stats,deletion,driver-api,clock}.ts
packages/driver-mock/src/index.ts
packages/driver-eudi/src/{index,verifier,dcql,trust}.ts
packages/driver-yoti/src/index.ts  packages/driver-didit/src/index.ts
apps/server/src/{index,app,env,log,http,floor,cookies,redis,db,drivers,mailer,cli}.ts
apps/server/src/routes/{dac,wellknown,flow,delete,drivers,probes}.ts
apps/server/src/pages/*.tsx  apps/server/src/pages/styles.css  apps/server/src/client/flow.ts
apps/server/tests/*.test.ts  apps/server/tests/harness.ts
apps/example-app/src/index.ts
e2e/tests/*.spec.ts
deploy/komodo/compose.yaml  deploy/komodo/compose.wildcard.yaml
docs/{deployment,security,integration,dpia-template,processing}.md  docs/findings/*.md
```

Package names: `@herodes/dac-client`, `@herodes/dac-conformance`, `@herodes/formats`, `@herodes/core`, `@herodes/driver-{mock,eudi,yoti,didit}`, `@herodes/server`, `@herodes/example-app`, `@herodes/e2e`.

Test databases as in afuera: MongoDB on `127.0.0.1:27017`, Redis on `127.0.0.1:6379`, each test file with its own database name / key prefix.

---

## Milestone 0 — Repository and Tidesson shape

### Task 0.1: Workspace skeleton

**Files:** Create `mise.toml`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `biome.json`, `tsconfig.base.json`, `.gitignore`, `.envrc`, `version.txt` (`0.1.0`), `CHANGELOG.md` (empty "Unreleased"), `CLAUDE.md`.

**Interfaces:** Produces root scripts `build`, `test` (turbo, `--concurrency=1`), `typecheck`, `lint` (`biome check .`), `format`, `e2e`, matching afuera's `package.json`.

- [ ] **Step 1:** Copy the shape of afuera's root files; versions in `mise.toml`: the current Bun 1.4.x, Node 26, pnpm 10.x (look them up, pin exactly).
- [ ] **Step 2:** `CLAUDE.md` with the hard rules of this plan's Global Constraints, build/test commands and the release steps (afuera's CLAUDE.md "Release" section with `herodes` names).
- [ ] **Step 3:** Run `pnpm install && pnpm lint && pnpm typecheck`. Expected: exit 0 with no packages yet.
- [ ] **Step 4:** Commit `chore: workspace skeleton`.

### Task 0.2: Minimal server with probes and logging

**Files:** Create `apps/server/{package.json,tsconfig.json}`, `apps/server/src/{index,app,env,log,http}.ts`, `apps/server/src/routes/probes.ts`; Test `apps/server/tests/probes.test.ts`.

**Interfaces:**
- Produces `logStatic(message: string): void`, `logError(where: string, err: unknown): void` (afuera's bodies, prefix `herodes:`).
- Produces `createApp(deps: AppDeps): Hono` and `main(argv: string[]): Promise<number>` with subcommands `serve` and `healthcheck`.
- Produces `readVersion(): string` from `/app/VERSION` or `HERODES_VERSION`, fallback `0.0.0-dev`.

- [ ] **Step 1: Failing tests** — `GET /healthz` → 200, body `ok`; `GET /api/version` → 200, body equals `readVersion()`; `healthcheck` exits 0 against a running server and 1 when none listens.
- [ ] **Step 2:** `pnpm --filter @herodes/server test` → FAIL.
- [ ] **Step 3:** Implement with Hono on `Bun.serve`; port from `HERODES_PORT` (default 8080).
- [ ] **Step 4:** Tests pass.
- [ ] **Step 5:** Commit `feat(server): probes and static logging`.

### Task 0.3: CI, image, Dependabot

**Files:** Create `.github/workflows/ci.yml`, `.github/workflows/docker.yml`, `.github/dependabot.yml`, `Dockerfile`, `.dockerignore`, `compose.yaml` (pulls the image, for local runs), `compose.build.yaml`, `.env.example`.

- [ ] **Step 1:** Take afuera's files and replace names: image `ghcr.io/symphonic-navigator/herodes`, cache scope `herodes`, binary `/app/herodes.js`, env prefix `HERODES_`. CI services MongoDB 8 and Redis 8 as in afuera. Look up current action SHAs and base-image digests instead of copying afuera's.
- [ ] **Step 2:** `docker build --build-arg VERSION=0.1.0-test .` locally; `docker run` the image and `curl /api/version`. Expected: `0.1.0-test (…)`.
- [ ] **Step 3:** Commit `ci: Tidesson product shape`; open PR "Milestone 0". Expected: CI and Docker Build green.

---

## Milestone 1 — Spikes (findings, no product code)

Each spike ends with `docs/findings/<topic>.md` (what was checked, with links and dates; what it means for the plan; a recommendation) and a message to Chris. Spikes may include throwaway code under `spikes/`, deleted before merge. They run while milestones 2 to 4 are built.

### Spike 1A: EU verifier sidecar and ZKP (spec 13.1, 13.2; K2)

Answer, with evidence:
1. Which verifier backend to run: `eu-digital-identity-wallet/eudi-srv-web-verifier-endpoint-23220-4-kt` or the AV fork; is a container image published; which tag to pin; how to configure trust sources, client id scheme (`pre-registered` / `x509_san_dns`), logging to minimum.
2. The exact endpoints the driver calls (`POST /ui/presentations` with DCQL, `GET /ui/presentations/{transaction}` with `response_code`), recorded as request/response fixtures for the verifier mock in Task 9.1.
3. ZKP (Longfellow, mdoc): does the backend verify ZKP presentations today; if not, what is missing.
4. Is a TypeScript library mature enough to replace the sidecar (default answer: no, sidecar stays).
5. Relying-party registration and certificates for AV app and wallets; the acceptance trusted list and test issuer to develop against.
6. Whether the sidecar runs in CI cheaply enough (decides between recorded mock only and an extra job).

Outcome to Chris: sidecar choice and ZKP state; Chris decides before release whether the `eu` example sets `zkpOnly` (spec 6.4).

### Spike 1B: Yoti and Didit (spec 13.3)

For each provider: hosted-flow API (session creation, redirect, return), webhook authentication (exact scheme), sandbox access, methods offered with their assurance, whether a bare "18 or older" answer is possible with no evidence returned, what billing counts as one verification. Record fixtures for Task 10. If a provider returns evidence unavoidably, that goes to Chris before Task 10 starts (brief 7).

### Spike 1C: Runtime libraries on Bun

Confirm on the pinned Bun: `hash-wasm` Argon2id with m = 64 MiB, `jose` ES256 sign/verify, `nodemailer` SMTP, `ioredis`, `react-dom/server` `renderToString`, Tailwind CLI build. Measure Argon2id v1 parameters (m 64 MiB, t 2, p 1) on a laptop and in a 1-vCPU container. Output: table of timings; the reference-host measurement follows with `herodes bench-kdf` (Task 7.5) on staging.

### Spike 1D: Double-blind and the KIDS Act text (spec 13.4, 13.6)

Which jurisdictions demand double-blind verification and whether the EU app / Yoti / Didit variants satisfy it; read the KIDS Act operative articles (28, 29, 43) from the official text if reachable, otherwise say so. Update spec section 10 by PR if anything changed.

---

## Milestone 2 — DAC contract artifacts

### Task 2.1: JSON Schemas and vectors

**Files:** Create `spec/v1/schemas/{header,request,redeem,lookup,delete,answer,par-response,error,metadata}.schema.json`, `spec/v1/vectors/{keys,subjects,messages,answers}.json`, `scripts/generate-dac-vectors.ts`, `spec/v1/README.md`; Test `spec/v1/schemas.test.ts` (run by a tiny `@herodes/spec` workspace package, MIT).

**Interfaces:** Produces the files above. `keys.json` holds fixed **test-only** ES256 keys (one app, one service), marked as such. `subjects.json`: `[{ input: string, normalised: string | null }]` (`null` = invalid). `messages.json` and `answers.json`: `[{ name, jws, verdict: "valid" | "invalid", reason }]` against a fixed `now`.

- [ ] **Step 1: Failing tests** — every schema compiles under ajv 2020-12; every `valid` vector's payload validates against its schema and every `invalid` one is rejected by schema or by the rule named in `reason`; the metadata example in `dac-v1.md` 4.2 validates.
- [ ] **Step 2:** Run → FAIL (no schemas).
- [ ] **Step 3:** Write the schemas from DAC 5.1–5.7 verbatim: `exp - iat ≤ 120` cannot be a schema rule, so the vector carries `reason: "lifetime"`; answers have `additionalProperties: false`. Vectors must cover: each claim missing; `alg` ≠ ES256; `typ` wrong; `jwk`/`jku`/`x5u`/`x5c` headers; unknown `crit`; `exp` 121 s after `iat`; `iat` 31 s in the future (invalid) and 29 s (valid); `jti` 15 and 65 chars; `state` 15 and 257 chars; `subject` and `confirm_email` together; answers with an extra claim, wrong `aud`, `exp - iat` ≠ 300. Subjects: the Review Focus item 4 inputs, plus `Email:A@B.org` → `email:a@b.org`, `GitHub:583231` → `github:583231`, `account:AbC` keeps `AbC`, 321-byte subject → `null`.
- [ ] **Step 4:** Tests pass; `bun run scripts/generate-dac-vectors.ts` twice gives identical files except signatures (ES256 is randomised: verdict tests verify, not compare bytes).
- [ ] **Step 5:** Commit `feat(spec): DAC v1 schemas and vectors`.

---

## Milestone 3 — Reference client (`@herodes/dac-client`, MIT)

### Task 3.1: Subjects and normalisation

**Files:** `packages/dac-client/src/subjects.ts`; Test `packages/dac-client/tests/subjects.test.ts`.

**Interfaces:** Produces
- `normaliseSubject(raw: string): string` (throws `DacSubjectError`), the single normalisation used by server and client;
- `subjectFor.email(confirmedAddress)`, `subjectFor.google({ email })`, `subjectFor.discord({ id, email?, verified })`, `subjectFor.github({ id, primaryEmail?: { email, verified } })`, `subjectFor.account(id)`, each returning a normalised subject.

- [ ] **Step 1: Failing tests** — `subjects.json` vectors; `discord` with `verified: false` → `discord:<id>`; `github` without verified primary → `github:<id>`; `google` always `email:`.
- [ ] **Step 2–4:** FAIL, implement, PASS.
- [ ] **Step 5:** Commit.

### Task 3.2: Signing, answer verification, replay

**Files:** `packages/dac-client/src/{sign,answer,jti,index}.ts`; Tests `tests/{sign,answer}.test.ts`.

**Interfaces:** Produces
```ts
interface JtiStore { seenBefore(jti: string, exp: number): Promise<boolean> } // atomic check-and-remember
class MemoryJtiStore implements JtiStore
interface DacClientOptions { issuer: string; appId: string; privateJwk: JWK; kid: string; jtiStore: JtiStore; fetch?: typeof fetch; now?: () => number }
function createDacClient(o: DacClientOptions): {
  startFlow(p: { returnUri: string; state: string; subject?: string; confirmEmail?: string; profile?: string; blockingVariant?: 'malicious_compliance' | 'restricted' }): Promise<{ redirectUrl: string; requestJti: string }>;
  redeem(code: string, expect: { requestJti: string; state: string }): Promise<'confirmed' | 'not_confirmed'>;
  lookup(subject: string): Promise<'confirmed' | 'not_confirmed'>;
  delete(subject: string): Promise<void>;
}
function verifyAnswer(jws: string, expect: { issuer: string; appId: string; req: string; state?: string }, jwks: JWKSource, jtiStore: JtiStore, now: number): Promise<'confirmed' | 'not_confirmed'> // throws DacAnswerError
```
Metadata and JWKS discovered from `<origin>/.well-known/dac/t/<tenant>`; JWKS cached ≤ 1 h, refetched once on unknown `kid`.

- [ ] **Step 1: Failing tests** — every `answers.json` vector gets its verdict; `redeem` rejects wrong `req`, wrong `state`, a reused `jti`, an extra claim (M4); signed requests validate against the schemas with `exp - iat = 120`; `startFlow` posts form-encoded `request=` and returns `<start_endpoint>?request_uri=…`; `subject` + `confirmEmail` together throws before any request; skew of 30 s accepted, 31 s rejected.
- [ ] **Step 2–4:** FAIL, implement with `jose`, PASS (fetch mocked).
- [ ] **Step 5:** Commit.

### Task 3.3: Gate policy and key generation CLI

**Files:** `packages/dac-client/src/{gate,cli}.ts`; Test `tests/gate.test.ts`.

**Interfaces:** Produces `gateDecision(account: { confirmedAt?: number; gateStartedAt?: number }, policy: { mode: 'signup' | 'existing'; graceDays: number }, now: number): 'allow' | 'check'` (brief 3.2a; does nothing clever: `signup` → `check` unless confirmed; `existing` → `allow` within grace, else `check`); bin `dac-client generate-app-key --kid <kid>` printing private and public JWK.

- [ ] Steps 1–5 as above; tests: signup unconfirmed → check; existing within grace → allow; at grace end → check; confirmed → allow; generated key verifies a signature made with it. Commit; open PR "Milestone 3".

---

## Milestone 4 — Formats (`@herodes/formats`)

### Task 4.1: Identifier input and derivation

**Files:** `packages/formats/src/{input,derive,bytes}.ts`; Test `tests/derive.test.ts`.

**Interfaces:** Produces
```ts
const ARGON2_V1 = { m: 65536 /* KiB */, t: 2, p: 1, len: 32 } as const;
function identifierInput(tenant: string, scope: string, subject: string): Uint8Array; // "herodes/v1/id"\0tenant\0scope\0subject, subject already normalised
function scopeFor(subject: string, appId: string): string; // appId for account:, "" otherwise
function deriveKeys(input: Uint8Array, tenantSecret: Uint8Array, params?: Argon2Params): Promise<{ lookupId: Uint8Array; contentKey: Uint8Array }>;
```
Exactly spec 4.2: salt = HMAC-SHA-256(secret, "herodes/v1/argon2-salt"); Argon2id; HKDF-SHA-256 with the secret as salt and infos `herodes/v1/lookup`, `herodes/v1/content`.

- [ ] **Step 1: Failing tests** — vectors in `vectors/v1/derive.json` (generated with `ARGON2_V1`); same subject in tenants `a` and `b` → different `lookupId` (tenant separation); `account:x` in apps `p` and `q` → different; `email:` ignores app id; secret shorter than 32 bytes throws.
- [ ] **Step 2–4:** FAIL, implement with `node:crypto` `argon2()` (spike 1C) and `@noble/hashes`, cross-checked against `hash-wasm` in the tests, PASS.
- [ ] **Step 5:** Commit.

### Task 4.2: Record format and expiry

**Files:** `packages/formats/src/{record,expiry}.ts`; Tests `tests/{record,expiry}.test.ts`.

**Interfaces:** Produces
```ts
type Assurance = 'verified' | 'estimated' | 'declared';
type RecordContent =
  | { k: 'c'; th: 18; at: number; m: string; a: Assurance; p: string }
  | { k: 'b'; u: number; pu?: number };
const RECORD_V1_LENGTH = 169;
function sealRecord(content: RecordContent, contentKey: Uint8Array, tenant: string, lookupId: Uint8Array, nonce?: Uint8Array): Uint8Array;
function openRecord(c: Uint8Array, contentKey: Uint8Array, tenant: string, lookupId: Uint8Array): RecordContent; // throws RecordError
function recordExpiry(content: RecordContent, o: { reverifyDays: number | null; inactivityDays: number | null; lastUse: number }): Date;
function needsRefresh(storedX: Date, newX: Date): boolean; // newX - storedX > 30 days
```
Canonical JSON in the key order shown, padded with `0x00` to 128 bytes; `aad` per spec 4.3. With both `reverifyDays` and `inactivityDays` null, confirmed records expire 3650 days after `lastUse` (the "far date" of spec 14).

- [ ] **Step 1: Failing tests** — vectors; every sealed record is exactly 169 bytes for a confirmed record with the longest allowed `m` and `p` and for a block; content over 128 bytes throws; wrong tenant or lookup id fails to open; `recordExpiry` returns a UTC midnight, the day after the later of `u`/`pu` for blocks, `at + R` with re-verification, `lastUse + inactivityDays` otherwise; boundary `u` = exactly midnight → next midnight (Review Focus 5).
- [ ] **Step 2–4:** FAIL, implement with `@noble/ciphers` `xchacha20poly1305`, PASS.
- [ ] **Step 5:** Commit.

### Task 4.3: Flow sealing and handles

**Files:** `packages/formats/src/flow.ts`, `scripts/generate-format-vectors.ts`; Test `tests/flow.test.ts`.

**Interfaces:** Produces `flowHandle(flowSecret: Uint8Array): string` (base64url HMAC-SHA-256(flowSecret, "herodes/v1/flow-handle")), `sealFlow(state: unknown, flowSecret): Uint8Array`, `openFlow<T>(blob, flowSecret): T` (HKDF info `herodes/v1/flow`, XChaCha20-Poly1305, version byte `0x01`), `referenceHandle(hmacKey: Uint8Array, driver: string, reference: string): string`.

- [ ] Steps 1–5: vectors; wrong secret fails; handle is not the secret. Generator writes all `vectors/v1/*.json`. Commit; open PR "Milestone 4".

---

## Milestone 5 — Core and the DAC API with the mock driver

From here, every server test runs through `apps/server/tests/harness.ts`: starts the app on a random port with a config built in the test, a fresh Mongo database, a Redis prefix, captured stdout/stderr, a fake clock (`Clock` from core), the mock driver, and an in-memory mailer.

### Task 5.1: Configuration

**Files:** `packages/core/src/config/{schema.json,load,types}.ts`; Test `packages/core/tests/config.test.ts`.

**Interfaces:** Produces `loadConfig(yamlText: string, env: Record<string, string | undefined>, drivers: DriverRegistry): HerodesConfig` (throws `ConfigError` with a static, value-free message), types `HerodesConfig`, `TenantConfig`, `AppConfig`, `ProfileConfig { methods: string[]; fallback?: string[]; euCertifiedOnly?: boolean; zkpOnly?: boolean }` exactly as spec 8.1.

- [ ] **Step 1: Failing tests** — the spec 8.1 example loads; missing `regulation`, `complaintContact`, `operator` or `product` → error; secret env variable unset or not 32 bytes → error; paid method without `costCap` → error; `euCertifiedOnly` with a non-certified or `estimated` method in `methods` → error, the same method in `fallback` → ok; `zkpOnly` with a non-`zkp` method → error; unknown driver → error; `returnUris` not absolute https or over 512 characters → error; tenant id `ACME` → error; method ids and profile names outside the `@herodes/formats` patterns (`METHOD_PATTERN`, `PROFILE_PATTERN`, spec 4.3) → error; the error message contains no config value.
- [ ] **Step 2–4:** FAIL, implement with `yaml` + ajv, PASS.
- [ ] **Step 5:** Commit.

### Task 5.2: Driver API and the mock driver

**Files:** `packages/core/src/driver-api.ts`, `packages/driver-mock/src/index.ts`; Test `packages/driver-mock/tests/mock.test.ts`, `packages/core/tests/driver-api.test.ts`.

**Interfaces:** Produces the spec 6.3 interface verbatim, plus
```ts
interface MethodDescriptor { id: string; assurance: Assurance; paid: boolean; euCertified: boolean; zkp: boolean; label: string; hint: string }
interface DriverContext { tenant: string; report(reference: string, outcome: 'adult' | 'not_adult' | 'failed'): Promise<void>; publicUrl(path: string): string; clock: Clock }
type DriverRegistry = Map<string, () => Driver>;
```
Mock methods: `mock:pass`, `mock:fail` (not adult), `mock:error` (failed), `mock:slow` (reports after a configurable delay), `mock:paid` (`paid: true`), `mock:zkp` (`zkp`, `euCertified`). Hand-over is a redirect to `/t/<tenant>/drivers/mock/complete?ref=…`, which reports and redirects back.

- [ ] **Step 1: Failing tests** — `report` accepts only the three outcomes (type test with `// @ts-expect-error` passing an object); mock reports each outcome once; a second report for the same reference is ignored.
- [ ] Steps 2–5: FAIL, implement, PASS, commit.

### Task 5.3: Tenant keys, metadata, JWKS, answers

**Files:** `packages/core/src/{keys,answers,tenant}.ts`, `apps/server/src/routes/wellknown.ts`; Test `apps/server/tests/wellknown.test.ts`, `packages/core/tests/answers.test.ts`.

**Interfaces:** Produces `loadSigningKeys(envValue: string): SigningKeySet` (JSON array of private JWKs with `kid` and `state: next|active|retired`, exactly one `active`), `publicJwks(set, now): JWKS` (next + active + retired within 10 min of retiring), `signAnswer(set, claims: AnswerClaims): Promise<string>` with `typ: dac-answer+jwt`, fixed-length `jti` (22 chars base64url of 16 bytes).

- [ ] **Step 1: Failing tests** — a `next` key is in the JWKS but never signs, and a `retired` key leaves the JWKS 10 minutes after retiring (S5); metadata equals the DAC 4.2 example for tenant `acme` at `age.example.org`; JWKS has no private members; an answer verifies with `verifyAnswer` from the client; two answers for `confirmed` and `not_confirmed` with the same `state` have equal length; unknown tenant → `404` with the static body.
- [ ] Steps 2–5. Commit.

### Task 5.4: Pushed request and start

**Files:** `packages/core/src/par.ts`, `apps/server/src/routes/dac.ts` (par, start), `apps/server/src/{redis,cookies}.ts`; Test `apps/server/tests/par.test.ts`.

**Interfaces:** Produces `verifyAppMessage(tenant, raw: string, typ: string, now): Promise<AppClaims>` (throws `InvalidRequest` — one class, no detail), `pushRequest(...)→{ requestUri, expiresIn: 60 }`, `consumeRequest(tenant, requestUri): Promise<PushedRequest | null>` (atomic `GETDEL`). Replay cache: Redis `SET NX` on `HMAC(app, jti)` until `exp`.

- [ ] **Step 1: Failing tests** — every invalid `messages.json` vector → `400 {"error":"invalid_request"}` with identical bytes; unregistered `return_uri` (also with trailing slash or different case) → 400 (M4); replayed `jti` → 400; `request_uri` used twice → second `start` shows the static "link no longer valid" page with no `Location` header; after 60 s → same; valid start → 200 blocking page with variant from the app, overridden by `blocking_variant`; flow cookie `__Host-f` with `Secure; HttpOnly; SameSite=Lax; Path=/` and no `Max-Age`; nothing in Redis contains the subject in clear (scan all keys).
- [ ] Steps 2–5. Commit.

### Task 5.5: Records, derivation gate, semaphore, vouched flow

**Files:** `packages/core/src/{records,semaphore,flow}.ts`; Test `apps/server/tests/flow-vouched.test.ts`, `packages/core/tests/semaphore.test.ts`.

**Interfaces:** Produces `class Semaphore { constructor(limit = 2, queue = 16); run<T>(fn: () => Promise<T>): Promise<T> }` (throws `Busy` beyond the queue), `RecordStore { read(tenant, lookupId): Promise<{ c: Uint8Array; x: Date } | null>; write(tenant, lookupId, c, x); delete(tenant, lookupId) }` (collection `records_<tenant>`, TTL index on `x` with `expireAfterSeconds: 0`), `FlowEngine` with `afterIdentifier(flow)`, `chooseMethod(flow, method)`, `applyOutcome(flow, outcome)`, `finish(flow): Promise<{ redirect: string }>`. A test-only counter `derivationCount` exposed through `DriverContext`-free hook `onDerive` (M5 test).

- [ ] **Step 1: Failing tests** — vouched `subject` with `mock:pass` → record written, answer `confirmed`; same subject again → straight `confirmed` without method choice; `mock:fail` → block record, answer `not_confirmed`, next flow within 24 h shows the not-confirmed page; a confirmation older than `reverifyDays` goes to method choice again; a hit on a confirmed record moves `x` only when `needsRefresh` is true; `mock:error` → nothing written (Mongo count unchanged); `onDerive` never fires before signature verification or code confirmation; semaphore with limit 1, queue 0 and a held slot → browser gets "busy" page, API `503`, both after the floor; every document in `records_*` has exactly keys `_id`, `c` (169 bytes), `x` (UTC midnight) (M2).
- [ ] Steps 2–5. Commit.

### Task 5.6: Driver callbacks, outcome deposit, codes and token

**Files:** `packages/core/src/codes.ts`, `apps/server/src/routes/{drivers,dac}.ts` (token), `apps/server/src/floor.ts`; Test `apps/server/tests/{outcome,token}.test.ts`.

**Interfaces:** Produces `withFloor(floorMs: number, jitterMs: number, handler)` (afuera's latency floor), `issueCode(tenant, app, requestJti, answerClaims): Promise<string>` (43 chars, Redis 60 s, holds the signed answer), `redeemCode(tenant, appId, code): Promise<string | null>`. Floors from config: token 150 + 50 ms (spec 3.2), lookup and delete 250 + 50 ms (DAC 7). Driver routes mounted under `/t/<tenant>/drivers/<id>/` only.

- [ ] **Step 1: Failing tests** — `webhook before return`, `return before webhook`, `duplicate webhook` (Review Focus 1): exactly one record write, one code; webhook for an unknown reference → 200/204 per driver convention, no state change; second redemption → 400; code redeemed by another app → 400; code after 60 s → 400; `flush redis mid-flow` (Review Focus 3): start → flush → callback, redeem, page reload all fail cleanly, Mongo unchanged; token response time ≥ floor for all outcomes.
- [ ] Steps 2–5. Commit.

### Task 5.7: Lookup and API delete; no-leak test

**Files:** `packages/core/src/deletion.ts`, `apps/server/src/routes/dac.ts` (lookup, delete); Tests `apps/server/tests/{lookup,no-leak}.test.ts`.

**Interfaces:** Produces `lookup(tenant, appId, subject): Promise<'confirmed' | 'not_confirmed'>` (refreshes `x` per `needsRefresh`), `deleteSubject(tenant, appId, subject): Promise<void>`.

- [ ] **Step 1: Failing tests** — lookup of confirmed, blocked, unknown → answers of equal length, `req` = lookup `jti`, no `state`; timing of the three within 20 ms of each other over 30 runs; `account:x` confirmed in app `p` is `not_confirmed` for app `q`; delete → 204 whether or not a record existed, then lookup `not_confirmed`; **no-leak**: a full flow with marker subject, code, state and provider reference, then fail if any marker appears in captured stdout/stderr, any Mongo document outside `c`, or any Redis key or value.
- [ ] Steps 2–5. Commit; open PR "Milestone 5".

---

## Milestone 6 — Hosted pages and the browser flow

### Task 6.1: Page rendering and headers

> Note from milestone 5: `apps/server/src/pages.ts` renders the flow pages as plain HTML with the spec 7.1 headers; replace it here. The flow engine (`packages/core/src/flow.ts`) returns a view per step, including the new `timeout` page (`docs/copy.md`). The identifier step (`step: 'identifier'`) is where Task 6.2's email confirmation plugs in: after the code is confirmed, call the same path as a vouched subject (`afterIdentifier`).

**Files:** `apps/server/src/pages/{layout,blocking,email,code,methods,wallet,waiting,confirmed,not-confirmed,no-method,busy,invalid-link,failed,delete}.tsx`, `apps/server/src/pages/styles.css`, `apps/server/src/http.ts` (headers); Test `apps/server/tests/pages.test.ts`.

**Interfaces:** Produces `renderPage(page: PageName, vars: PageVars): string` and `pageResponse(html, opts)` setting the spec 7.1 headers; copy as constants in `apps/server/src/pages/copy.ts`, taken verbatim from `docs/copy.md` plus the spec 7.4 additions (which this task also adds to `docs/copy.md`). Tailwind CSS compiled into `dist/styles.css` and served from `/assets/` with a content hash.

- [ ] **Step 1: Failing tests** — every page has the exact CSP string of spec 7.1, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; no page contains "Herodes" (case-insensitive), any `http` URL other than the tenant's own, or an inline `<script>`/`style=`; blocking page for both variants contains `{regulation}`, `{operator}`, `{product}` substituted; not-confirmed page contains the complaint sentence of spec 7.3; every flow page has "Back to {product}".
- [ ] Steps 2–5. Commit.

### Task 6.2: Email confirmation

**Files:** `packages/core/src/{email,codes}.ts`, `apps/server/src/{mailer,routes/flow}.ts`; Test `apps/server/tests/email-code.test.ts`.

**Interfaces:** Produces `Mailer { send(to: string, subject: string, text: string): Promise<void> }` (nodemailer SMTP; in tests an in-memory outbox), `sendEmailCode(flow, address)`, `checkEmailCode(flow, code): Promise<'ok' | 'wrong' | 'exhausted' | 'expired'>`.

- [ ] **Step 1: Failing tests** (S1) — six digits; 10 min validity; 5 wrong attempts exhaust; a new code invalidates the old; `confirm_email` address shown read-only and a POST with another address is ignored; mail is plain text with product name and code, no links; codes compared in constant time (uses `timingSafeEqual`).
- [ ] Steps 2–5. Commit.

### Task 6.3: Method choice, hand-over, waiting, every exit (M1)

**Files:** `apps/server/src/routes/flow.ts`, `packages/core/src/profiles.ts`, `apps/server/src/client/flow.ts` (the one first-party script: status polling and device default); e2e `e2e/tests/{flow,exits,urls}.spec.ts`.

**Interfaces:** Produces `availableMethods(app, profile, state: { capReached: Set<string>; paidBlocked: boolean }): { methods: MethodDescriptor[]; fallback: MethodDescriptor[] }`; flow routes under `/t/<tenant>/f/`: `email`, `code`, `methods`, `go/<method>`, `wait`, `status` (JSON `{ done: boolean }` for polling), `back`, `continue`.

- [ ] **Step 1: Failing tests** — e2e with `driver-mock`, Chromium: each exit of spec 3.2 (confirmed, not adult, blocked, back link, `mock:error`, cap with no free method, flow timeout, driver throws) ends in a 303 to `return_uri?code=` and an answer of the same length; `not_confirmed` exits only after a click; **URLs** (M3): over a whole flow, no navigated URL, `Referer` or history entry contains the subject, `state`, a code before the return, or an answer; second tab and reload after finish (Review Focus 2); single method still shown as a choice; fallback methods under "Other ways to confirm your age"; waiting page works without JavaScript through `<meta http-equiv="refresh">`.
- [ ] Steps 2–5. Commit; open PR "Milestone 6".

---

## Milestone 7 — Abuse, cost, deletion, statistics, CLI

### Task 7.1: Rate limits

> Note from milestone 6: code sending is `FlowEngine.sendCode` (`packages/core/src/flow.ts`); it caps codes per flow (3) but not per address across flows: hook the per-address and per-client-address limits of spec 5.1 in there, before the mail is sent. Pages render from `apps/server/src/pages/` (React, `renderPage`), copy in `pages/copy.ts`; the e2e package is `e2e/` (Bun + Playwright, `startHarness({ listen: true })`).

**Files:** `packages/core/src/ratelimit.ts`; Test `apps/server/tests/ratelimit.test.ts`.

**Interfaces:** Produces `RateLimiter.hit(tenant, key: RateKey, now): Promise<boolean>` with the spec 5.1 table as defaults; client addresses and identifiers as HMAC under a process-memory key rotating daily (afuera's rule); client address from `X-Forwarded-For` only when `HERODES_TRUST_PROXY=true`.

- [ ] Tests per table row (61st request in a minute → `429 {"error":"slow_down"}` server-to-server, static page in the browser); code sending capped per address across different client addresses; no Redis key contains a raw address (scan). Steps 2–5, commit.

### Task 7.2: Cost cap and paid blocks

**Files:** `packages/core/src/{costcap,blocks}.ts`; Test `apps/server/tests/costcap.test.ts`.

**Interfaces:** Produces `CostCap.tryReserve(tenant, driver, now): Promise<boolean>` (Mongo `costs` with `$inc` and a guard, UTC day and month windows, counted when the session is created), `CostCap.reached(tenant, driver, now)`.

- [ ] Tests: 20th paid session allowed, 21st hides paid methods for everyone; month cap independent of day cap; `cap window rollover` (Review Focus 5); server restart keeps counts; `paidBlockDays: 7` hides paid methods for that subject for 7 days while free methods return after 24 h; no-method page and `no_method` statistic (S8). Steps 2–5, commit.

### Task 7.3: Statistics

**Files:** `packages/core/src/stats.ts`; Test `packages/core/tests/stats.test.ts`.

**Interfaces:** Produces `Stats.count(tenant, app, event: 'flow_started' | 'confirmed' | 'not_confirmed' | 'lookup' | 'no_method' | 'cap_reached', now)` (Mongo `stats`, one document per tenant, app and UTC day, TTL 400 days), `Stats.read(tenant?, days)`.

- [ ] Tests: counts per day; documents hold no identifiers or addresses (key whitelist). Steps 2–5, commit.

### Task 7.4: Hosted deletion

> Note from milestone 6: reuse `emailSubject`, `newEmailCode`, `sameCode`, `codeMail` (`packages/core/src/email.ts`) and the email/code page components (`apps/server/src/pages/email.tsx`); the delete page's copy is already in `docs/copy.md`.

**Files:** `apps/server/src/routes/delete.ts`; Test `apps/server/tests/delete-page.test.ts`.

- [ ] Tests: address → code → "Deleted." for existing and non-existing records with identical response bytes; derivation only after the code (M5 counter); rate-limited like code sending. Steps 2–5, commit.

### Task 7.5: CLI

**Files:** `apps/server/src/cli.ts`; Test `apps/server/tests/cli.test.ts`.

**Interfaces:** Subcommands of spec 8.2 (`serve`, `check-config`, `generate-secret`, `generate-signing-key --tenant`, `rotate-secret --tenant`, `stats`, `delete`, `healthcheck`) plus `bench-kdf` (prints Argon2id timing for `ARGON2_V1` over 20 runs: min, median, p95) for spike 1C on the reference host.

- [ ] Tests: `check-config` exits 0 / 1 without printing config values; `generate-secret` prints 32 random bytes base64url; `generate-signing-key` prints a JWK `loadSigningKeys` accepts; `delete` removes a record; `rotate-secret` prints the warning of spec 4.5. Steps 2–5, commit; open PR "Milestone 7".

---

## Milestone 8 — Conformance suite and example app

> Note from milestone 7: rate limits answer `429 {"error":"slow_down"}`; the harness lifts every limit (`rateLimits` in `baseConfig`) because its fake clock never leaves one window, so a conformance run against the harness needs no extra setup, but one against a real server with defaults must stay under 60 browser requests per minute per client address and 10 `start`s per 10 minutes. The CLI lives in `apps/server/src/cli.ts`; `herodes stats` and `herodes delete` need `HERODES_MONGO_URL` (and the configuration for `delete`).

### Task 8.1: `@herodes/dac-conformance` (MIT)

**Files:** `packages/dac-conformance/src/{index,service,client,timing}.ts`, bin `dac-conformance`; Test `apps/server/tests/conformance.test.ts` (runs the suite against the harness).

**Interfaces:** Produces `runServiceSuite(target: { metadataUrl: string; app: { appId: string; privateJwk: JWK; kid: string; returnUri: string }; driveBrowser: (startUrl: string, end: ExitKind) => Promise<string /* code */> }): Promise<SuiteReport>` and `runClientSuite(client: ClientUnderTest): Promise<SuiteReport>`, checking every item of DAC 10. `driveBrowser` is supplied by the implementation under test (for Herodes: Playwright plus the mock driver).

- [ ] Tests: suite passes against Herodes; deliberately broken fixtures (a server adding a claim, a server reusing codes, a client accepting an extra claim) fail the matching check. Steps 2–5, commit.

### Task 8.2: Example app (MIT)

**Files:** `apps/example-app/src/index.ts` (Hono on Bun, two pages: sign-up gate and "existing account" gate, both blocking variants via two app ids); e2e `e2e/tests/example-app.spec.ts`; `docs/integration.md` with the five sign-in cases of brief 3.2, each with a worked example and a test referencing `subjectFor`.

- [ ] e2e: example app → Herodes → mock → back → "confirmed" shown; lookup after confirmation works for `email:` and `account:`. Steps 2–5, commit; open PR "Milestone 8".

---

## Milestone 9 — `eudi` driver (after spike 1A and Chris's answer)

> Done in milestone 9, with these departures from the tasks below: `createPresentation` takes `{ method, nonce, scheme, redirectTemplate? }` and returns one transaction (`{ transactionId, link }`); the driver opens two per attempt, because the sidecar fixes per transaction whether its result is polled (cross-device) or read with `response_code` (same-device). `zkpOnly` has no ZKP query: v0.1.0 ships without ZKP (spec 14), so both methods are `zkp: false` and the driver refuses a ZKP flow; `zkp` is not a configuration switch. Trust is the sidecar's (spec 6.4): `trust.ts` holds the always-accept check and the sidecar settings, and the configuration names no trusted list. Same-device is bound to the starting browser through the flow cookie: the driver API gained `ctx.attemptOf(req)` and an optional `driver.cancel(reference)` (spec 6.3). The e2e test is `e2e/tests/wallet.test.ts`; `conformance-eudi.yml` checks transactions and answer shapes against the real image (no wallet takes part). The cloud build environment cannot pull GHCR blobs, so the manual workflow has not run yet.

### Task 9.1: Verifier client and recorded mock

**Files:** `packages/driver-eudi/src/{verifier,dcql}.ts`, `packages/driver-eudi/tests/fixtures/*.json` (from spike 1A), `packages/driver-eudi/tests/verifier-mock.ts`.

**Interfaces:** Produces `createPresentation(cfg, { method: 'av-app' | 'wallet'; zkpOnly: boolean; nonce: string }): Promise<{ transactionId: string; sameDevice: string; crossDevice: string }>`, `fetchResult(cfg, transactionId, responseCode?): Promise<'adult' | 'not_adult' | 'pending' | 'failed'>`; DCQL requests only `age_over_18` from `eu.europa.ec.av.1` (av-app) or the PID (wallet).

- [ ] Tests: the DCQL query requests exactly one claim; nonce and audience mismatch → `failed` (S4); `response_code` required for same-device; `zkpOnly` → ZKP-only query; the full presentation is never returned from the module (return type). Steps 2–5, commit.

### Task 9.2: Driver, wallet page, QR, trust list

**Files:** `packages/driver-eudi/src/{index,trust}.ts`, `apps/server/src/pages/wallet.tsx` (QR as server SVG); Test `packages/driver-eudi/tests/driver.test.ts`, e2e `e2e/tests/wallet.spec.ts` (against the verifier mock).

- [ ] Tests: methods `av-app`, `wallet` are `verified`, `euCertified`, free; `zkp` set per sidecar capability from config; phone user agent shows the deep link first, desktop the QR, the other always below; certificates and trusted list only from config; polling ends the flow when the result arrives. Manual workflow `conformance-eudi.yml` runs the driver against the real sidecar image. Steps 2–5, commit; open PR "Milestone 9".

---

## Milestone 10 — `yoti` and `didit` drivers (after spike 1B)

### Task 10.1 / 10.2: One driver each

> Done in milestone 10 without sandbox keys: fixtures and provider mocks are written from the documented shapes (marked so in `tests/fixtures/README.md`), Didit's workflow object is a guess, and the manual workflow `sandbox-commercial.yml` checks both drivers against the real sandboxes and uploads recordings once the keys are repository secrets. Replace the fixtures with recordings before the release (milestone 11). Methods added beyond the starting names: `yoti:id-document`, `didit:age-estimation`.

> Note from milestone 6: a redirect hand-over to another origin is shown as the self-advancing "Taking you to {provider}…" page (CSP `form-action`, spec 7.1); drivers need nothing for it. The mock's `handoverOrigin` option is how the e2e tests exercise that path.

**Files:** `packages/driver-{yoti,didit}/src/index.ts`, `tests/fixtures/*.json` (from spike 1B), `tests/driver.test.ts`.

**Interfaces:** Each implements `Driver`; methods per spike finding (`yoti:digital-id`, `yoti:age-estimation`, `didit:id-document` as starting names), all `paid: true`, `euCertified: false`, `zkp: false`, assurance per method.

- [x] Tests: session creation requests the threshold-only result; webhook with a wrong or missing signature → no state change (brief 6); valid webhook reports exactly one outcome; any evidence field in a fixture response is dropped (the outcome report is the only output, and a no-leak test with a fixture containing a marker date of birth stays green); cost cap reserved before the session is created and the session is not created when the cap is reached. Steps 2–5, commit; open PR "Milestone 10".

---

## Milestone 11 — Stack, documentation, review, first release

### Task 11.1: Komodo stack

> Note from milestone 9: the `verifier` service needs `SIDECAR_SETTINGS` from `packages/driver-eudi/src/trust.ts`, its public URL routed by Traefik (the wallet fetches `request_uri` and posts its response there; only `/wallet/*` public, never `/ui/*`), an access certificate, and a trust validator (`eudi-srv-trust-validator`, configured with the EU AV trusted list) at `VERIFIER_TRUSTVALIDATOR_SERVICEURL`: without one the sidecar trusts every issuer, so the stack must not start the verifier without it.

**Files:** `deploy/komodo/compose.yaml`, `deploy/komodo/compose.wildcard.yaml`, `.env.example`.

- [ ] Afuera's stack shape with services `herodes`, `mongo`, `redis` (`--save "" --appendonly no`), `verifier` (image pinned by digest, logging minimal, log driver `none`); databases on an internal network; `herodes` and `verifier` with egress; Traefik labels with access logs and tracing off; `HERODES_IMAGE` defaulting to `:latest`, staging sets `:prerelease`. Verify with `docker compose -f deploy/komodo/compose.yaml config` and a local run with the mock driver. Commit.

### Task 11.2: Documentation

**Files:** `README.md` (configuration table, "Images and releases", "Deploy with Komodo", license table), `docs/deployment.md`, `docs/security.md` (formats, derivation parameters, residual risks of spec 12), `docs/dpia-template.md`, `docs/processing.md`, example profiles `eu` and `commercial-only` with the `zkpOnly` note of spec 6.2.

- [ ] Every config key in spec 8.1 appears in the README table (a test greps the schema's keys against the README). Commit.

### Task 11.3: Independent review and release preparation

- [ ] Independent review of key derivation, record format and signing (brief 8): a fresh reviewer reads `packages/formats`, `packages/core/src/{keys,answers,par,codes}.ts` against the spec; findings fixed or recorded in `docs/security.md`.
- [ ] Re-check spec section 10 against the current KIDS Act text (spec 13.6).
- [ ] Final copy polish with Chris (brief 3.6).
- [ ] `herodes bench-kdf` on the staging host; if the median is outside 50 to 100 ms, adjust `ARGON2_V1` once, regenerate vectors, and record it (spec 4.2).
- [ ] When Chris asks for the release: `version.txt` `0.1.0`, `CHANGELOG.md` dated, PR "Release v0.1.0", and the tag commands for Chris.

---

## Points for Chris in this plan

These are choices the plan makes that the spec left open; none needs an answer before work starts, but each can be changed in review:

1. **Normalisation lives in the MIT client** (`normaliseSubject`) and the server imports it, so client and server cannot drift. The record format stays AGPL in `packages/formats`.
2. **No TTL means 3650 days**: with both `reverifyDays` and `inactivityDays` set to `null`, confirmations expire ten years after last use (the "far date" of spec 14, made concrete).
3. **Spikes run first and in parallel** with the contract, client and formats work, so driver work starts with findings in hand.
4. **`herodes bench-kdf`** is added to the CLI so the Argon2id parameters can be measured on the real host before the release.
5. **Libraries** beyond afuera's: `jose`, `ajv`, `yaml`, `hash-wasm`, `qrcode`, `nodemailer`, `react`/`react-dom`, Tailwind. Spike 1C confirms each on Bun.
