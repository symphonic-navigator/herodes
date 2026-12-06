# Herodes — specification

Status: draft v1 for Chris's approval, 2026-12-06 · Builds on `PROJECT-BRIEF.md` v0.7, `docs/reviews/2026-12-06-blue-team.md` and `docs/copy.md` · The app contract is `spec/dac-v1.md`

This document says what Herodes v1 does, precisely enough to write tests from it. The brief says why; where a decision of Chris's shapes something here, the reason sits next to it. Blue-team items are marked (M1 to M5, S1 to S8), as are the KIDS Act consequences (K1 to K5).

Contents: 1 Scope · 2 Architecture · 3 Flow · 4 Records and cryptography · 5 Abuse and cost · 6 Profiles, methods, drivers · 7 Hosted pages · 8 Configuration and CLI · 9 Operations · 10 Regulation (KIDS Act, DSA) · 11 Testing · 12 Residual risks · 13 Open for the build · 14 Decisions in this spec

## 1. Scope

v1 is: the DAC v1 contract with schemas, vectors and a conformance suite; the reference client; the server with hosted and blocking pages; the drivers `mock`, `eudi` (EU age verification app and EUDI wallets, through the verifier sidecar), `yoti`, `didit`; configuration file and CLI; images, CI and a Komodo stack in the Tidesson "product" shape.

Not in v1, as in the brief: admin UI, thresholds other than 18, geolocation, OIDC, an end-user account of any kind, the `declared` age-range driver.

## 2. Architecture

### 2.1 Runtime and stack

Decided by Chris (2026-12-06): **Bun** runs the server, as in afuera. Why: one bundled file in a slim image, the same Dockerfile, CI and release shape as afuera. Node is used for tooling and tests where a tool needs it.

- TypeScript strict, pnpm workspaces, turbo, biome; versions pinned in `mise.toml` (same as afuera).
- MongoDB 8 for records, cost counters and aggregate statistics.
- **Redis 8 without persistence** for everything short-lived: pushed requests, codes, flow state, replay caches, rate-limit counters. Added in this spec (the brief named only MongoDB) because M5 and S1 need fast counters with TTLs, and because nothing short-lived should reach a disk. A Redis restart aborts running flows; their people start again.
- The EU verifier backend as a sidecar container (6.4).
- Hosted pages are **server-rendered React** with Tailwind, compiled at build time; one small first-party script for wallet status polling and the device default. No client-side app bundle.

### 2.2 Repository

```
spec/                     DAC contract: dac-v1.md, v1/schemas, v1/vectors          (MIT)
packages/dac-client/      reference client for apps (TypeScript)                   (MIT)
packages/dac-conformance/ conformance suite for services and clients               (MIT)
packages/formats/         record format, derivation, padding: the only implementation (AGPL)
packages/core/            flow, storage, profiles, rate limits, cost cap, driver API (AGPL)
packages/driver-mock/     always-pass, always-fail, fail-technically, slow           (AGPL)
packages/driver-eudi/     EU age verification app + EUDI wallets via the sidecar      (AGPL)
packages/driver-yoti/                                                                (AGPL)
packages/driver-didit/                                                               (AGPL)
apps/server/              the service, hosted pages, CLI                             (AGPL)
apps/example-app/         small app using the client, both blocking variants         (MIT)
e2e/                      Playwright end-to-end tests                                (AGPL)
deploy/komodo/            stack files
```

`packages/formats` follows afuera's `crypto-formats` rule: every stored format exists once, with a version byte and generated test vectors; changing a format means a new version and new vectors, never a silent edit.

### 2.3 Tenants

A tenant is a legal entity. Everything below is per tenant and never shared: server secret, signing keys, apps and their keys, driver credentials, cost caps, MongoDB collections (`records_<tenant>`), Redis key prefix. There is no code path that takes two tenants. A tenant id is `[a-z0-9-]{1,32}` and appears in URLs (`/t/<tenant>/...`).

### 2.4 Public addresses

The host name is neutral and is never committed: docs and tests use `age.example.org`. Why (brief 5): the name Herodes is for the repository, not for the address bar or a wallet's consent dialog.

| Path | Purpose |
|---|---|
| `/t/<tenant>/dac/v1/{par,start,token,lookup,delete}` | DAC endpoints (`spec/dac-v1.md`) |
| `/.well-known/dac/t/<tenant>[/jwks.json]` | Metadata and keys |
| `/t/<tenant>/f/...` | Hosted pages of a running flow |
| `/t/<tenant>/delete` | "Delete my record" |
| `/t/<tenant>/drivers/<driver>/...` | Driver callbacks and webhooks |
| `/healthz`, `/api/version` | Probes and version (Tidesson convention) |

## 3. Flow

### 3.1 Sequence

1. **Pushed request (M3).** The app's server posts the signed request to `par`. Herodes verifies signature, claims, `return_uri` against the app's exact allow-list (M4), replay (`jti`), and answers a `request_uri` (single use, 60 s). Nothing in the browser URL carries an identifier. The rule "vouched requests are never created in a browser" is now enforced by the protocol: only a server holding the app key can push.
2. **Start.** The browser arrives at `start`. Herodes consumes the `request_uri`, creates a flow (3.3), sets the flow cookie, and shows the **blocking page** (7.2) with the variant from the request or the app.
3. **Identifier.**
   - `subject` present: nothing to ask.
   - `confirm_email` present: Herodes sends a code to that address; the person cannot edit it.
   - Neither: the person enters an address; Herodes sends a code.
   Codes per S1 (5.2).
4. **Derive (M5).** Only now, with an identifier that is authenticated (code confirmed, or vouched by a verified app signature), Herodes runs the derivation (4.2) under the derivation semaphore and reads the record.
5. **Existing record.**
   - Confirmed, not due for re-verification, and from a method the flow's profile offers (`methods` or `fallback`): the flow ends `confirmed`. A confirmation from a method the profile does not offer counts as absent, so `euCertifiedOnly`, `zkpOnly` and `doubleBlindOnly` also limit which past confirmations are accepted, and removing a method from a profile retires the confirmations it produced there (milestone 11 review). Lookups apply the same rule with the app's default profile.
   - Blocked: the "not confirmed" page with the remaining time; the flow ends `not_confirmed` when the person follows its link.
6. **Method choice.** The methods of the profile, in profile order, minus paid methods while the cost cap is reached or the person's paid block runs (5.4, 5.5). An empty list shows the "try again tomorrow" page (S8). A single method is still shown as a choice: the person should see what is about to happen.
7. **Hand-over.** The driver starts a session at the proof source and returns a hand-over: a redirect (Yoti, Didit) or a wallet presentation (same-device deep link and cross-device QR, both offered; the device decides only which is shown first, per Chris's decision in brief 3.1).
8. **Result.** The proof source reports to Herodes server to server. **Only that authenticated result changes state (S3)**; the browser's return from the proof source only tells Herodes to look. Results are idempotent and bound to the flow by the driver's own reference; a result for an unknown or finished flow is dropped silently.
9. **Store.** Outcome `adult` writes a confirmed record; `not_adult` writes a block (5.3). `failed` (technical failure, outage, abort at the proof source) writes nothing, per Chris's rule that only "not old enough" blocks.
10. **Return (M1, M4).** Herodes issues a code bound to the app and request, and sends the browser to `return_uri?code=...`. The app redeems it server to server for the signed answer (DAC 5.4). Decided by Chris (2026-12-06): the answer travels by **code redemption**, not in a form POST or the fragment. Why: nothing readable sits in any URL, the code is useless without the app's key, and it works with `SameSite=Lax` cookies and without JavaScript in the app (a cross-site form POST would drop the app's session cookie).

### 3.2 Every exit is the same (M1)

Each of these ends is a 303 to `return_uri?code=...` and an answer of identical shape: confirmed; not old enough; blocked; aborted by the person (every hosted page has "Back to {product}"); proof source failure or outage; cost cap with no free method; flow timeout; driver error. All but `confirmed` produce `not_confirmed`.

Timing: every `not_confirmed` end shows a page and returns only when the person follows its link, so the moment of return is human, not reason-dependent. `confirmed` redirects at once. The token endpoint answers after a fixed floor (default 150 ms + 0 to 50 ms jitter) above its slowest path. Code, answer and response sizes are identical across ends (fixed-length `jti`, `req`, `state` echoed as sent).

Tested by the conformance suite with `driver-mock` producing each end.

### 3.3 Flow state

- The flow cookie `__Host-f` holds a random 256-bit **flow secret** (`Secure`, `HttpOnly`, `SameSite=Lax`, path `/`, no `Max-Age`: a session cookie).
- Redis holds the flow under `HMAC(flow secret)` as ciphertext encrypted with a key derived from the flow secret (HKDF, XChaCha20-Poly1305). So Redis alone, or a memory dump of Redis, does not reveal which address is in which flow. Lifetime 30 minutes from start, 15 minutes idle.
- Driver references (provider session ids) map to the flow through a separate Redis entry `HMAC(driver, reference) → flow handle`, so a webhook without the cookie can deposit its outcome. The deposited outcome holds only `adult | not_adult | failed`; it joins the flow when the browser polls or returns.
- Format v1 (`packages/formats/src/flow.ts`): flow handle = base64url `HMAC-SHA-256(flow_secret, "herodes/v1/flow-handle")`; sealed state = `0x01` ‖ nonce (24) ‖ XChaCha20-Poly1305(`HKDF-SHA-256(flow_secret, no salt, "herodes/v1/flow")`, nonce, JSON right-padded with `0x00` to a fixed 4096 bytes, aad `"herodes/v1/flow" 0x00 tenant`): every stored flow has the same length (4137 bytes), so none gives away the length of the address, and a blob copied under another tenant's prefix does not open. State over 4096 bytes fails the write; every field is capped (the configuration caps return URIs at 512 characters). Reference handle = base64url `HMAC-SHA-256(key, "herodes/v1/reference" 0x00 driver 0x00 reference)` with a 32-byte key. Vectors: `packages/formats/vectors/v1/flow.json`.
- Flow state holds: tenant, app, request `jti`, `state`, `return_uri`, profile, blocking variant, the identifier once known, step, chosen method, driver reference, and the derived `lookup_id` and `content_key` once the identifier is authenticated (so the outcome can be stored without a second Argon2id run; they open exactly what the identifier in the same state would). Never evidence.
- Pushed requests and codes are stored the same way: the 32 random bytes behind the `request_uri` (`urn:dac:request:` + 43 characters of base64url) or the code name and seal their Redis entry with the flow sealing above, so Redis shows no subject, `state`, `return_uri` or answer. The replay cache keys (`jti`) and reference handles use a 32-byte key `HMAC-SHA-256(tenant_secret, "herodes/v1/redis-key")`, so they survive a restart and differ per tenant. Every Redis key of a tenant starts with `h:<tenant>:`.
- A flow is idle-limited to 15 minutes and lives at most 30; its Redis entry stays 30 minutes longer, so a timed-out flow still shows a page whose "Back to {product}" ends it `not_confirmed` with a code (DAC 6).

## 4. Records and cryptography

Format version 1, implemented once in `packages/formats`, with vectors.

### 4.1 Identifier input

```
input = "herodes/v1/id" 0x00 tenant 0x00 scope 0x00 subject
```

`subject` is normalised per DAC section 3. `scope` is empty for `email:` and provider subjects and the `app_id` for `account:` subjects, so account ids never meet across apps (brief 3.2).

### 4.2 Derivation (M5)

```
salt        = HMAC-SHA-256(tenant_secret, "herodes/v1/argon2-salt")           32 bytes
k           = Argon2id(input, salt, m = 64 MiB, t = 2, p = 1, len = 32)
lookup_id   = HKDF-SHA-256(ikm = k, salt = tenant_secret, info = "herodes/v1/lookup",  32)
content_key = HKDF-SHA-256(ikm = k, salt = tenant_secret, info = "herodes/v1/content", 32)
```

- `tenant_secret`: 32 random bytes from the environment, never in MongoDB or the repository. Why Argon2id with a server secret, per Chris (brief 3.2): with database and secret both leaked, address lists can only be tried slowly.
- The Argon2id parameters are part of format v1. The build spike measures them on the reference host and may adjust them once before the first release (target 50 to 100 ms); after the release they change only with a new version.
- Argon2id runs **only** after the identifier is authenticated (3.1 step 4), and for lookups and deletions only after the app signature is verified. A process-wide semaphore bounds concurrent derivations (default 2, queue 16); beyond it, browser requests get the static "busy, try again" page and API calls `503`, both after the latency floor.
- Library: the runtime's built-in `node:crypto` `argon2()` (spike 1C): it runs on the native thread pool, so the event loop stays free, and it is about twice as fast as WebAssembly. The tests cross-check it against `hash-wasm` as an independent second implementation. Vectors: `packages/formats/vectors/v1/derive.json`.

### 4.3 Record

MongoDB collection `records_<tenant>`, one document shape for both outcomes:

```
{ _id: lookup_id (Binary 32), c: Binary(169), x: Date }
```

- `c` = `0x01` ‖ nonce (24) ‖ XChaCha20-Poly1305(content_key, nonce, plaintext, aad) where `aad = "herodes/v1/record" 0x00 tenant 0x00 lookup_id`. Always 1 + 24 + 128 + 16 = 169 bytes.
- `plaintext` = canonical JSON, right-padded with `0x00` to **128 bytes**; longer content is a bug and fails the write.
  - confirmed: `{"k":"c","th":18,"at":<unix s>,"m":"<driver:method>","a":"verified|estimated|declared","p":"<profile>"}`
  - blocked: `{"k":"b","u":<blocked until>,"pu":<paid blocked until, optional>}`
  - Limits that keep the longest confirmed record inside 128 bytes (119 bytes): times are unix seconds `0` to `9999999999`; a method is `[a-z0-9-]{1,12}:[a-z0-9-]{1,19}`; a profile name is `[a-z0-9-]{1,24}`. The configuration schema uses the same patterns. Opening a record accepts only the canonical form and zero padding.
- `x` (TTL index, M2) is present on **every** record and always a UTC midnight (day buckets):
  - blocked: the day after the later of `u` and `pu`;
  - confirmed with re-verification period `R`: the day after `at + R`;
  - confirmed without: the day after **last use + inactivity period** (default 730 days), refreshed when a flow or lookup hits the record and the stored `x` is more than 30 days older than the new value.
- "The day after t" is the UTC midnight that starts the next day, so `t` exactly on midnight gives the following midnight. With both `reverifyDays` and `inactivityDays` null, confirmations expire the day after last use + 3650 days (14).
- Primitives from `@noble/ciphers` and `@noble/hashes`, as in afuera. Vectors: `packages/formats/vectors/v1/{record,expiry}.json`, written by `scripts/generate-format-vectors.ts` straight from this section without importing the package.

**What M2 achieves and what it does not.** No field is present on one kind and absent on the other, and all records have the same length. The expiry date still differs: a block expires within days, a confirmation in months or years. This does not reach a person: without the tenant secret no record can be tied to an identifier, and whoever has the secret and a candidate address can decrypt the record anyway. What a database dump alone shows is how many blocks were written recently, an aggregate (only with `paidBlockDays`, 5.3). The inactivity expiry is a change against the brief, see section 14.

### 4.4 Answers

ES256 JWS per DAC 5.6, signed with the tenant's active key. The `jti` is always 22 characters, and a `confirmed` payload carries four spaces of JSON whitespace before its closing brace, so both results to the same request have the same length (3.2); the claims are unchanged. Signing keys come from the environment as JWK private keys with `kid` and state `next | active | retired` (S5); the JWKS publishes `next` and `active` and keeps `retired` keys for 10 minutes after they stop signing.

### 4.5 Secret rotation

Rotating a tenant secret makes every record of that tenant unfindable: everyone verifies again (brief 3.2). No migration in v1. The CLI's `rotate-secret` prints a new secret and the warning; the old records expire by TTL.

## 5. Abuse and cost

### 5.1 Rate limits

All counters in Redis with TTLs. Client addresses and identifiers reach Redis only as HMACs under a random key that lives in process memory and rotates daily (afuera's rule).

| Key | Default | Configuration key |
|---|---|---|
| per client address, all public endpoints (the browser pages: `start`, the flow pages, the deletion page) | 60 / minute | `clientPerMinute` |
| per client address, server-to-server (DAC API, metadata, JWKS, driver callbacks, the waiting page's status poll) | 1200 / minute | `clientApiPerMinute` |
| per client address, `start` | 10 / 10 minutes | `startPer10Minutes` |
| per app, `par` | 600 / minute | `parPerMinute` |
| per app, `token` | 600 / minute | `tokenPerMinute` |
| per app, `lookup` and `delete` together (S2) | 600 / minute, lookups counted per day in statistics | `lookupPerMinute` |
| per address, code sending (M5, S1) | 3 / hour | `codesPerAddressPerHour` |
| per client address, code sending | 10 / hour | `codesPerClientPerHour` |
| per client address, paid sessions started (5.4) | 10 / UTC day | `paidPerClientPerDay` |
| per authenticated identifier, paid sessions started (5.4) | 3 / UTC day | `paidPerIdentifierPerDay` |

Milestone 7 added the rows for the API (DAC 8 asks for limits on every endpoint per app and per client address): an app's server sends all its requests from few addresses, so the browser row (60 / minute) cannot apply to it; driver callbacks and the waiting page's poll (every 2 seconds) count there too. Windows are fixed and aligned to UTC (minute, 10 minutes, hour); a hit over the limit still counts. Every limit is configuration (`rateLimits`, section 8.1) with this table as defaults.

- Over a limit, the API answers `429 {"error":"slow_down"}` (DAC 5.1) and a browser gets a static page (HTTP 429, "Too many requests.", no link, no detail). Per-app limits are counted after the app's signature is verified, so they name the app the message proves.
- The code limits are one counter per address and one per client address for every flow and the deletion page together, checked before the mail is sent and after the flow's own limit (3 codes per flow). Over either, the page shows one notice ("We can't send more codes right now"), so it does not tell which limit, or whether others asked for codes to that address.
- The client address is the socket's, or with `HERODES_TRUST_PROXY=true` (behind a reverse proxy only) the right-most `X-Forwarded-For` entry, the one the proxy added. It is used only as a counter key, under the HMAC above: IPv4 as is (IPv4-mapped IPv6 too), IPv6 by its /64, because one host usually holds a whole /64. With more than one proxy in front (a CDN before Traefik), the right-most entry is the inner proxy's view of the outer one, and all clients share one counter: v1 assumes exactly one proxy.
- The HMAC key lives in the memory of one process: a restart starts a new key and so empties every window, and two replicas would each count apart (every limit times the replica count). v1 runs one instance; a shared, daily derived key is the way out if that changes.

### 5.2 Email codes (S1)

Six digits, uniform random, valid 10 minutes, at most 5 attempts per code, at most 3 codes per address per hour; compared in constant time. Sending a new code invalidates the old one. The mail is plain text with the product name and the code, from the tenant's SMTP configuration; no tracking, no links.

### 5.3 Blocks

Free methods are never blocked: after `not_adult` the person can start again at once (Chris's decision on the second blue-team review MF1; brief 3.4 had 24 hours). A block on free methods would let an app that vouches for a subject see a recent `not_adult` on the hosted pages, and another address bypasses it anyway. Only the tenant option `paidBlockDays` (off by default) writes a block, and only for paid methods: a record `{k: "b", u: <now>, pu: <now + paidBlockDays>}`, keyed on the identifier, also for vouched identifiers. Without it, `not_adult` writes nothing. A technical failure or an age estimate below the threshold never blocks (3.1 step 9, 6.5).

### 5.4 Cost cap

Required for every paid method (`paid: true`): `perDay` and `perMonth` counts of verifications, windows in UTC. A paid driver without a cap is not loaded and the server refuses to start (fail closed). Example configuration: 20 per day, 300 per month (Chris's decision, brief 3.4).

- Counted when Herodes creates a paid session at the proof source, because that is what providers bill.
- Counters live in MongoDB (`costs`, per tenant, driver and window): they must survive restarts, otherwise a restart resets the month. They hold counts only.
- When the cap is reached, paid methods are left out for everyone until the window resets. No mark on individuals.
- Milestone 7 details: the cap is required for **every driver that offers a paid method**, whether a profile uses one or not. The session is reserved against both windows (MongoDB `$inc` guarded by the cap, `costs` documents `{ _id: "<tenant>:<driver>:d:<YYYY-MM-DD>" | "…:m:<YYYY-MM>", n, x }`) right before the driver starts it; a reservation refused because someone else took the last one sends the person back to the method choice without that method. A reservation stays counted when the driver then fails, because the provider may bill it. A flow already past the choice finishes after its window closes. The statistic `cap_reached` counts flows that met a reached cap (on reaching the method choice, and on a refused reservation), at most once per flow.

- **One person must not use up the cap for everyone** (milestone 11, second blue-team review). A flow starts at most two paid sessions ("Try again" included); paid sessions also count per client address and per authenticated identifier (its `lookup_id`, under the rate limiter's daily HMAC key) per UTC day (5.1). Past any of these, the flow no longer offers paid methods, exactly as at the cap: free methods stay, and with none left the S8 page appears.

### 5.5 Nobody locked out silently (S8)

When no method remains (cap reached and no free method, or every method unavailable), the person sees "try again tomorrow" with the contact line, the flow ends `not_confirmed` (M1), and the day's statistics count a `no_method` event.

### 5.6 Statistics instead of metrics

There is no metrics endpoint: counting per request is logging. MongoDB `stats` holds aggregate daily counts per tenant and app: flows started, confirmed, not confirmed, lookups, `no_method`, cap reached. No identifiers, no client addresses. `herodes stats` prints them. Kept 400 days. Statistics are best effort: a failed write is logged by class and never breaks a flow; `cap_reached` and `no_method` count at most once per flow (an atomic marker in Redis), `confirmed` and `not_confirmed` once the code is issued, `lookup` after the lookup succeeded.

### 5.7 Deletion

- Hosted `/t/<tenant>/delete`: address, code, delete. The derivation runs after the code (M5). Answer "Deleted." whether or not a record existed, with the same bytes and after the lookup floor. Codes as in 5.2 (10 minutes, 5 attempts, 3 per deletion) under the shared code limits of 5.1; the mail is the "Deletion code mail" of `docs/copy.md`. The state is sealed in Redis like a flow (3.3) under its own session cookie `__Host-d`, so a deletion never touches a flow in another tab; it lives 30 minutes. The page names no product and has no "Back to {product}".
- DAC `delete` for any subject type, signed by the app (brief 3.4).
- `herodes delete --tenant <t> --subject <s> [--app <a>]` for requests that reach the operator by other means.

## 6. Profiles, methods, drivers

### 6.1 Methods

A method is `<driver>:<method>`, e.g. `eudi:av-app`, `eudi:wallet`, `yoti:digital-id`, `yoti:age-estimation`, `didit:id-document`. Each method declares in the driver:

| Field | Meaning |
|---|---|
| `assurance` | `verified`, `estimated` or `declared` (brief 3.5), descriptive, stored with the record |
| `paid` | needs a cost cap |
| `euCertified` | relies on a proof-of-age attestation certified under the EU Age Verification Scheme, with the issuer checked against the EU AV trusted list |
| `zkp` | the presentation is a zero-knowledge proof (KIDS Act proposal Art. 28(3), section 10) |
| `doubleBlind` | neither the site learns who, nor the proof provider which site (spike 1D; France, Italy) |
| `label`, `hint` | copy for the method choice |

### 6.2 Profiles (K1)

A profile is an ordered list of methods; the order is the display order. Profiles may set `euCertifiedOnly: true`: the loader then refuses (fail closed) any method that is not `euCertified`, and any `declared` or `estimated` method. Profiles may also set `zkpOnly: true`: the loader refuses any method that is not `zkp`, and the `eudi` driver then requests only ZKP presentations, so a wallet without ZKP support cannot complete the check. Profiles may set `doubleBlindOnly: true` the same way: the loader refuses any method that is not `doubleBlind`, and drivers that can (Yoti's `double_blind` session option) are told so when they start (spike 1D).

A profile may also have a **`fallback`** list: methods shown below the main ones under "Other ways to confirm your age". The switches apply to `methods` only; `fallback` is the operator's explicit choice of what to offer people who cannot use the main methods. Herodes cannot know who has a wallet or the EU app, so the person chooses.

**People without a wallet.** The EU age verification app works standalone, without an EUDI wallet, and presents by zero-knowledge proof. People get their proof of age into it with a passport or ID card (NFC), a national eID, a banking app, or in person (for example at a post office), depending on the Member State. So "no wallet" mostly means "use the EU app", and `eudi:av-app` and `eudi:wallet` are two ZKP methods, which matches the guidelines' call for more than one method. The real gaps, as of December 2026: the app is piloted in seven Member States (Cyprus, Denmark, France, Greece, Ireland, Italy, Spain), not in Austria; and people without a smartphone depend on a national offline activation that not every state offers. No ZKP method without a device exists. That is what `fallback` covers until the national solutions are everywhere.

The documentation ships two example profiles (brief 3.5), now shaped by the KIDS Act proposal:

```yaml
eu:
  euCertifiedOnly: true
  methods: [eudi:av-app, eudi:wallet]                 # free national solutions first
  fallback: [yoti:digital-id, didit:id-document]      # until the KIDS Act applies; see below
commercial-only:
  methods: [yoti:digital-id, didit:id-document, yoti:age-estimation]
```

Once the KIDS Act applies with Art. 28(3) as proposed, the operator sets `zkpOnly: true` and removes `fallback` from `eu`; people who then have no method see the S8 page with the complaint contact (5.5). The docs say so next to the example.

A commercial method enters `eu` `methods` only once its attestation is certified under the scheme (K1). Why `euCertifiedOnly` as a switch and not a check on the profile's name: names are the operator's, the rule should be visible in the configuration. The docs state plainly: `declared` never belongs in an EU profile; `estimated` is transitional for EU use at most.

### 6.3 Driver interface

```ts
interface Driver {
  id: string;                                         // "eudi", "yoti", ...
  methods: MethodDescriptor[];
  configure(cfg: unknown, ctx: DriverContext): Promise<void>; // validates; throws = not loaded, server refuses to start
  routes(r: DriverRouter): void;                      // only under /t/<tenant>/drivers/<id>/
  start(flow: FlowHandle, method: string): Promise<Handover>;
}
type Handover =
  | { kind: 'redirect'; url: string; reference: string }
  | { kind: 'wallet'; sameDevice: string; crossDevice: string; reference: string };
// The only way back into the core:
ctx.report(reference: string, outcome: 'adult' | 'not_adult' | 'failed'): Promise<void>;
// Which attempt a callback's browser waits on (its flow cookie), for callbacks bound to the starting browser (S4):
ctx.attemptOf(req: Request): Promise<string | null>;
// Optional: the core dropped an attempt (back, another method, a new try).
driver.cancel?(reference: string): void;
```

- Drivers never return evidence to the core; the types make it impossible and a test checks that the core API accepts nothing else. A provider that returns evidence anyway has it discarded in the driver's memory, never logged.
- Driver callbacks authenticate the provider exactly as the provider specifies (signature, shared secret, mTLS); an unauthenticated callback never changes state (brief 6).
- Drivers are configured per tenant and enabled per app; a driver without configuration is not loaded.
- Adding a driver touches no core code: drivers are listed in the server's composition file only.

### 6.4 EU driver (`eudi`)

- Talks to the **EUDI verifier backend** (the open-source Kotlin service of the EU age verification blueprint; `av-srv-verifier-endpoint`, pinned by digest, spike 1A) as a sidecar on the stack's internal network: `POST /ui/presentations` with a DCQL query and nonce, `GET /ui/presentations/{transaction}` with `response_code` for the result. Each attempt opens two transactions, because the sidecar fixes per transaction how its result is read: a cross-device one (no redirect, polled by the driver) and a same-device one (with `wallet_response_redirect_uri_template`, read only with its `response_code`). Built in milestone 9.
- Requests only `age_over_18` from the proof-of-age attestation `eu.europa.ec.av.1` (method `av-app`) or from the PID of a scheme-conforming wallet (method `wallet`). Nothing else is requested, so nothing else can be returned.
- Same-device: deep link with `response_code` bound to the starting browser (S4): the wallet returns to the driver's `/return?response_code=…`, which carries no handle of ours; the driver asks the core which attempt the request's flow cookie waits on (`ctx.attemptOf`) and reads that attempt's result with the sidecar's `response_code`. A wallet that returns into another browser completes nothing there; the starting page keeps waiting, and the QR code still works. Cross-device: QR plus status polling from the page. Both offered; a phone sees the deep link first, a desktop the QR code.
- Checks nonce and audience on every presentation (S4): the sidecar verifies the device signature over the session transcript, which binds the nonce and the client id, and refuses a presentation that fails, so it never becomes readable. Issuer certificates against the **EU AV trusted list**: the sidecar's trust validator (`VERIFIER_TRUSTVALIDATOR_SERVICEURL`), configured in the stack (milestone 11). Herodes never sends a per-transaction `issuer_chain` (the sidecar would trust it instead of its sources) and treats an answer from a sidecar in always-accept mode (one carrying `trust_info`) as `failed`. The driver then reads `age_over_18` from the one ISO 18013-5 DeviceResponse it asked for (exactly one document of the requested docType, exactly one boolean element) and drops the rest in memory.
- **Zero-knowledge proofs (K2).** The blueprint has selected the Longfellow scheme (ECDSA anonymous credentials, mdoc) and the wallets ship it; the developer guide lists "DC API + ZKP" as the preferred verifier path. The reference verifier backend's ZKP support is not documented yet. The driver accepts ZKP presentations as soon as the sidecar verifies them; the build spike checks the state and Chris decides before release whether the `eu` example sets `zkpOnly` (section 10: the KIDS Act proposal makes ZKP mandatory for every age assurance measure).
- Client identification and access certificates are the sidecar's configuration, so going live is a configuration change (brief 7). Herodes's own `eudi` configuration names only the sidecar's internal URL, optionally the wallet link scheme per method (default `openid4vp`) and the poll interval.
- Methods: `av-app` and `wallet`, both `verified`, `euCertified`, free; `zkp: false` at v0.1.0 (section 14), so a `zkpOnly` profile cannot name them and the driver refuses a flow that requires ZKP. `av-app` is `doubleBlind`; `wallet` is not claimed, as it depends on the national wallet (spike 1D).

### 6.5 Commercial drivers (`yoti`, `didit`)

Hosted flow by redirect, result by authenticated webhook, threshold-only result requested where the provider offers it. Exact APIs, method lists and whether a bare threshold answer is possible are build-phase findings (13); a provider that insists on returning evidence goes to Chris first (brief 7).

Built in milestone 10 from spike 1B (`docs/findings/yoti-didit.md`); both give a bare "over 18", so nothing went to Chris under brief 7.

- Hosted flow by redirect; the browser returns to the driver's `/return`, which carries no handle of ours (provider parameters are ignored): the attempt is the one the flow cookie waits on (`ctx.attemptOf`), as for `eudi`.
- The webhook is authenticated as the provider specifies (Yoti: RSA-PSS signature in the body against Yoti's published key, configured by environment variable; Didit: HMAC-SHA256 `X-Signature-V2` or `X-Signature` with `X-Timestamp` within 300 s) and is **only a trigger**: the driver then reads the result by session id with the API key. Duplicate, late or out-of-order webhooks are harmless; the browser's return reads it too, and returned attempts whose result is still pending are polled. An attempt open after 30 minutes reports `failed`.
- `yoti`: methods `digital-id` (`verified`), `age-estimation` (`estimated`), `id-document` (`verified`); sessions of type `OVER` with threshold 18 for exactly one method. `COMPLETE` with `age` 18 → `adult`, `FAIL` → `not_adult` (for `age-estimation` → `failed`: an estimate below the threshold is no proof of being under 18, so no block, 3.1 step 9), `ERROR`, `CANCELLED`, `EXPIRED` → `failed`; anything else that is not pending fails closed.
- `didit`: methods `id-document` (`verified`) and `age-estimation` (`estimated`), each bound to a configured workflow that must be the method's ISO/IEC 27566-1 template with threshold 18: `configure()` reads it from Didit and refuses to start otherwise (when Didit cannot be reached at start, the check runs before the method's first session instead, so a Didit outage does not keep every tenant down). Behind that, a decision carrying evidence (date of birth, age, name, document number, image) reports `failed`. `Approved` → `adult`, `Declined` → `not_adult` (for `age-estimation` → `failed`, as for Yoti), `Abandoned`, `Expired` → `failed`, `In Review` waits. Ended sessions are deleted at Didit (`privacy_erasure`, configurable).
- All methods `paid`, not `euCertified`, not `zkp`, not `doubleBlind` (Yoti's `double_blind` option is not used in v1).
- **Age estimation with a buffer** (milestone 11, second blue-team review): `age-estimation` asks for a threshold of `estimationThreshold` (driver configuration, 18 to 30, default 25) instead of 18, for Yoti in the session and for Didit as the threshold its estimation workflow must have; the record still stores `th: 18`. Why: an estimate's error is a few years around the threshold, and the Commission's guidelines on Art. 28 DSA accept estimation only where it is accurate enough; a "challenge 25" buffer is the common practice. Someone between 18 and the buffer ends `failed` and can use another method.
- Verified at v0.1.0 against provider mocks written from the public documentation only; the manual workflow `sandbox-commercial.yml` checks them against the real sandboxes and records the answers once keys exist; it cannot receive webhooks, so their signatures are first checked against real providers on staging. Every provider call times out after 10 s.

## 7. Hosted pages

### 7.1 Rules (S6)

- `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`. On pages of a running flow, `form-action` also names the origin of the flow's return URI (`form-action 'self' https://shop.example.com`): browsers check the redirects of a form submission against `form-action`, and every exit after a button ("Back to {product}", a code that finds a confirmation) is a 303 to the return URI. Found by the browser tests of milestone 6. For the same reason, a hand-over to a proof source on another origin is not a 303 after the method button: the service answers with a short page ("Taking you to {provider}…") that moves on by `<meta http-equiv="refresh" content="0;url=…">` and a plain link, so `form-action` never needs the providers' origins.
- Flow POSTs are refused (the plain 404) when the browser says they come from another origin (`Sec-Fetch-Site` other than `same-origin`, or a foreign `Origin`): `SameSite=Lax` keeps other sites out, but not an app on a sibling host of the same site.
- `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on flow pages, `Strict-Transport-Security` behind TLS.
- No third-party scripts, fonts, images or analytics. QR codes rendered on the server as SVG.
- English only in v1; copy from `docs/copy.md`. No product name "Herodes" in pages, titles or mails.
- Every page of a running flow has "Back to {product}", which ends the flow `not_confirmed` (M1).

### 7.2 Blocking page

The variant is set per app in Herodes (`maliciousCompliance: true|false`, the variable name stays as written in the brief) and the signed request may override it (`blocking_variant`). Decided by Chris: one installation serves apps with different needs. `{regulation}` is a required tenant setting with no default; `{operator}` and `{product}` are required; `{feedback_url}` optional.

### 7.3 Not-confirmed page (K3, GDPR Art. 22)

Says the result, when trying again is possible, and **how to contest it**: the tenant's required `complaintContact` (URL or mail address), with the sentence "If you think this is wrong, contact {operator}: {complaint_contact}." Copy addition to `docs/copy.md` in the same PR. Why required: the KIDS Act proposal gives people a way to complain about an age result, and a 24-hour block is an automated decision.

### 7.4 Copy additions

This spec adds to `docs/copy.md`: the complaint line (7.3), "try again tomorrow" (5.5), "busy, try again" (4.2), the static "this link is no longer valid" page (DAC 5.2), and "Back to {product}" on every flow page.

## 8. Configuration and CLI

### 8.1 File

One YAML file (`HERODES_CONFIG`, default `/config/herodes.yaml`), validated against a JSON Schema at start; anything invalid and the server refuses to start. Secrets are never in the file, only the names of environment variables that hold them.

```yaml
publicUrl: https://age.example.org
rateLimits: { codesPerAddressPerHour: 3 }   # optional; defaults are the table of 5.1
tenants:
  acme:
    operator: Acme Ltd
    regulation: "EU rules on protecting minors online: the Digital Services Act and the proposed EU KIDS Act, which explicitly covers small providers"
    complaintContact: https://acme.example/contact
    privacyUrl: https://acme.example/privacy      # required, linked from every hosted page (GDPR Art. 13)
    imprintUrl: https://acme.example/imprint      # optional
    feedbackUrl: null
    secretEnv: HERODES_ACME_SECRET
    signingKeysEnv: HERODES_ACME_SIGNING_KEYS
    smtp: { urlEnv: HERODES_ACME_SMTP_URL, from: "age-check@acme.example" }
    reverifyDays: null            # off by default (brief 3.4)
    inactivityDays: 730           # section 4.3
    paidBlockDays: null           # off by default (brief 3.4)
    drivers:
      eudi: { verifierUrl: http://verifier:8080 }   # trust list and access certificate: the sidecar's configuration (6.4)
      yoti: { sdkIdEnv: HERODES_ACME_YOTI_SDK_ID, keyEnv: HERODES_ACME_YOTI_KEY, costCap: { perDay: 20, perMonth: 300 } }
    apps:
      shop:
        product: Acme Shop
        maliciousCompliance: true
        rememberConfirmations: true   # false: no confirmation is stored or used for this app (spike 1D)
        keys: [{ kid: shop-2026-12, jwk: { kty: EC, crv: P-256, x: "...", y: "..." } }]
        returnUris: [https://shop.acme.example/age/return]
        defaultProfile: eu
        profiles:
          eu: { euCertifiedOnly: true, methods: [eudi:av-app, eudi:wallet], fallback: [yoti:digital-id] }
          commercial-only: { methods: [yoti:digital-id] }
```

### 8.2 CLI

`herodes serve` · `check-config` · `generate-secret` · `generate-signing-key --tenant <t> [--kid <k>]` (prints a signing key set with one active private JWK for the environment) · `rotate-secret --tenant <t>` · `stats [--tenant <t>] [--days n]` · `delete --tenant <t> --subject <s> [--app <a>]` · `bench-kdf [--runs n]` (Argon2id timing of format v1 on this host: min, median, p95) · `healthcheck`. No command prints a configuration value, a secret from the environment, a subject or a record; values the operator asks for (new secrets and keys) go to stdout, warnings to stderr. The client package has `dac-client generate-app-key` for apps.

## 9. Operations

Follows afuera (`scai-ngo/afuera`), the Tidesson "product" shape:

- **Versioning.** `version.txt` holds the next version; `CHANGELOG.md` gets the notes on release; releases are `vX.Y.Z` tags on the squash-merged "Release vX.Y.Z" PR, tagged by Chris.
- **CI** (`.github/workflows/ci.yml`): lint (biome), typecheck, build, test, with MongoDB and Redis as service containers and Chromium for e2e; actions pinned by SHA; on pushes to `master` and PRs. The verifier sidecar is not in CI; `driver-eudi` is tested against a recorded verifier mock, and a separate manual workflow runs it against the real sidecar.
- **Images** (`docker.yml`): `ghcr.io/symphonic-navigator/herodes`, built on every push and PR, pushed on `master` and tags, signed keylessly with cosign; `:latest` only on a `vX.Y.Z` tag, `:prerelease` on every version tag; build args `VERSION`, `GIT_SHA`, `BUILT_AT`. Base images by digest.
- **Container**: `bun` slim image, non-root, `read_only`, `cap_drop: ALL`, `no-new-privileges`, health check through `herodes healthcheck`.
- **Stack** (`deploy/komodo/compose.yaml`, same file for staging and production, differing in the Komodo Environment): herodes, MongoDB (`--slowms 600000`, log driver `none`), Redis (`--save "" --appendonly no`, log driver `none`), verifier sidecar; databases on an internal network; herodes and the sidecar with egress; Traefik router with access logs and tracing off; optional wildcard-certificate compose file as in afuera.
- **Client addresses**: behind Traefik, `HERODES_TRUST_PROXY=true` (5.1); the container is reachable only through the proxy.
- **Zero logging (S7)**: afuera's rules wholesale. `logStatic` and `logError` only; no request data, no error messages, no identifiers, no client addresses, no crash reporter. The verifier sidecar's logging is configured to the minimum and its container log is off.
- `/healthz` answers `ok`; `/api/version` the version string.
- **Backups**: tenant secrets and signing keys in the password manager and offline (losing a secret means everyone verifies again); the MongoDB volume as usual; Redis nothing.
- **Docs to ship** (blue-team EU check): `docs/deployment.md`, `docs/security.md` (formats and known limits), `docs/integration.md` (the five named sign-in cases of brief 3.2 with worked examples), a DPIA template and a description of processing for operators.

## 10. Regulation (K4)

Checked on 2026-12-06, re-checked by spike 1D the same day (`docs/findings/double-blind-kids-act.md`). The EU KIDS Act is still the Commission proposal COM(2026) 681 of 17 September 2026 (procedure 2026/0286 (COD)), referred to IMCO on 22 October 2026 and awaiting the committee's decision, with no Council general approach; **there is no final text**, so K4 can only be done against the proposal and must be repeated once it is adopted (13). The operative articles could not be read from EUR-Lex from this environment (the extracted text stops in the recitals); the article statements below rest on the recitals and explanatory memorandum, which were read, and on three independent commentaries that quote the articles identically (bratby.law, zyphe.com, dev.to/eidas-pro). Not legal advice.

| Question (K4) | Finding | Consequence for Herodes |
|---|---|---|
| Must providers use certified EU solutions **exclusively** (Art. 29)? | Yes, but for the **account gate** (Art. 6, the under-15 rule for social networking and video sharing): Art. 29(2) as quoted, "rely exclusively on an EU age verification solution using an EU proof of age attestation, provided by a third party". For setting aside the Chapter III safety-by-design defaults once a user is shown to be an adult (Art. 8; recital 25), Art. 29(4) allows other age assurance methods if they meet Articles 27 and 28. | Chris's products are adult-only, so they rely on the Art. 8 route: an adult established by age assurance. The certified EU solutions satisfy every route; commercial methods only the Art. 8 route, and only if they meet Art. 28. K1 stands: certified first, and `euCertifiedOnly` for profiles that must serve the account gate. |
| Is ZKP **mandatory** (Art. 28)? | Yes as proposed: Art. 28(3), quoted identically by all three sources, "Any age assurance measure shall be zero knowledge proof." The term is not defined in the proposal (the EDPS asked for a definition, per one source). Recitals 51 and 53 say the same. | Stronger than the review assumed. Methods get a `zkp` field and profiles a `zkpOnly` switch (6.1, 6.2). The commercial drivers are not ZKP today, so under the text as proposed they would not belong in any EU profile. The example `eu` profile ships without `zkpOnly` and with a commercial `fallback` while the act is a proposal, because the EU app is not yet available everywhere (6.2). |
| Complaint about an age result (Art. 29(5))? | Not confirmed in the article text. Recital 55 asks for an "effective internal complaint-handling mechanism", electronic and free of charge; Art. 21 is a complaint to the authority about infringements. | K3 stands, for this recital and for GDPR Art. 22: `complaintContact` is required (7.3). |
| Small and micro enterprises exempt? | No. Memorandum: "small and micro enterprises are not exempted from this Regulation". Exemptions are by kind of service (non-profit encyclopaedias, research, open-source platforms), not by size. | The blocking-page snippet in `docs/copy.md` is accurate. |
| Application date (Art. 43) | Six months after entry into force, per the commentaries; one notes the date is still bracketed in the proposal. | No date in Herodes; re-check before each release. |
| Existing accounts | Art. 6(4) per the commentaries: within six months of application, establish age or disable; Art. 32(2) allows other evidence where the provider has a "high degree of confidence". | Brief 3.2a (gate existing accounts at next sign-in) fits; the client's grace period must be shorter than this window. |
| Thresholds (K5) | 18 defines a minor; 15 for autonomous social and video accounts; 13 as the floor. Recital 24: nothing requires a provider to serve minors below 13, and providers that exclude minors remain bound to prevent their access. | Herodes stays at 18 by choice; the record keeps the threshold as a number. Recital 24 confirms the premise: an 18+ product still has to check. |
| Double-blind (13.4) | Required for porn services in France (Arcom référentiel, at least one double-anonymity option) and Italy (AGCOM 96/25/CONS, which also bars the site from recognising a returning user through the age system). Not found elsewhere. The EU AV blueprint is double-blind by design. | `eudi:av-app` is double-blind; Yoti only with its `double_blind` session option; Didit not. Spike 1D proposes a `doubleBlind` method field, a `doubleBlindOnly` profile switch and a per-app option to keep no records (milestone 5). |

## 11. Testing

Test-first per brief 8. Beyond unit tests per package:

| Test | Checks |
|---|---|
| Conformance (`packages/dac-conformance`) | DAC sections 5 to 7 against the server and against the client |
| Uniform exits (M1) | Every end of 3.2 via `driver-mock`: same answer shape, sizes, headers; token timing within tolerance |
| Records (M2) | Every record has `_id`, `c` of 169 bytes, `x` at UTC midnight; nothing else |
| No identifier in URLs (M3) | e2e: no browser URL, `Referer` or history entry contains the identifier, `state` or an answer |
| Answer binding (M4) | Client rejects wrong `req`, wrong `state`, reused `jti`, extra claims; server rejects unregistered `return_uri` |
| Derivation gate (M5) | A counter in tests proves Argon2id never runs before code confirmation or signature verification; semaphore overflow gives the busy answer |
| No leak (S7) | Whole system with marker identifiers, codes and provider references; fails if a marker appears in stdout, stderr, MongoDB (outside ciphertext) or Redis |
| Tenant separation | Same subject in two tenants: different `lookup_id`, different keys, no cross reads |
| Cost cap | Cap reached hides paid methods for everyone; restart keeps the counters; paid driver without cap refuses start |
| Format vectors | `packages/formats` vectors run in the server build |

## 12. Residual risks

- **Relay**: an adult can complete the check for someone else (S4). Inherent to remote age checks; documented.
- **Running process**: during a flow the identifier exists in memory. Herodes protects against database, backup and Redis theft, not against someone who controls the running machine (afuera's honest footnote applies).
- **Herodes-confirmed addresses**: without `subject` or `confirm_email`, the app cannot look the confirmation up later, and the person may confirm an address that is not their account's. Apps that need lookups send one of the two.
- **Lookup oracle** (S2): an app learns whether a subject it names is confirmed. Rate-limited, counted.
- **Expiry dates** (4.3): a dump shows how many blocks are recent.
- **Wallet availability**: where no national solution exists yet, the `eu` profile has nothing to offer; S8 makes this visible instead of silent.
- **"Recently failed" for vouching apps** (second blue-team review MF1): resolved by dropping the block on free methods (5.3). With `paidBlockDays` set, an app that vouches for a subject and drives the hosted pages itself sees fewer methods while the paid block lasts, so it can learn of a recent `not_adult`; keep `paidBlockDays` off unless that price is acceptable.
- **Deleting one's own block** (crypto review M2): only a paid block exists, and deletion removes it; another address is a bypass anyway. Accepted.
- **Code guessing** (crypto review L1): about 15 guesses per hour per address within the code limits; counters reset on restart.
- **Derivation capacity, restarts, shared NAT**: see `docs/security.md` section 4.

## 13. Open for the build (brief 7)

To be checked in the first build phase, each with a finding to Chris:

1. **Verifier spike**: which verifier backend image, whether a TypeScript library could replace it, and its ZKP support (K2). Done in spike 1A (`docs/findings/eu-verifier-zkp.md`): images are published (`av-srv-verifier-endpoint`, `eudi-srv-verifier-endpoint`); no TypeScript replacement; ZKP only over the Digital Credentials API and not in any official verifier yet.
2. **Relying-party registration** for the EUDI wallet and the AV app; no registration requirement is stated in the AV docs, the backend uses `pre-registered` or `x509_san_dns` client identification. Develop against the AV acceptance trusted list and test issuer.
3. **Yoti and Didit**: hosted flows, webhooks, methods, bare threshold answers.
4. **Double-blind** requirements per jurisdiction.
5. **Argon2id** parameters on the reference host (4.2).
6. The **KIDS Act**: read the operative articles from the official text (they were not readable from here), and re-check section 10 against each new text before each release; when it is adopted, K4 is done against the final text.

## 14. Decisions in this spec

Decided by Chris on 2026-12-06:

- Answer delivery by code redemption (3.1 step 10).
- Bun as server runtime (2.1).
- `eu` profile with a commercial `fallback` until the KIDS Act applies, then `zkpOnly` without fallback (6.2). Why: the DSA guidelines want more than one method today, the EU app is not live everywhere (Austria included), and the strict mode later is one configuration change.
- v0.1.0 ships without zero-knowledge proofs (6.4; spike 1A, 2026-12-06): `eudi` methods use the official verifier with plain mdoc presentation of `age_over_18` and declare `zkp: false`; the Digital Credentials API route with a ZK verifier follows once an official verifier supports it. Why: the KIDS Act is still in committee, the EU app's ZK is not in its production build, and an experimental verifier in the trust path is the weaker position.

Made in this spec, for Chris's review in the PR:

- Redis without persistence for short-lived state (2.1).
- `confirm_email` request field next to `subject` (DAC 5.1), so an app can have Herodes confirm an address it already knows and still look it up later.
- **Inactivity expiry for confirmations** (4.3): without a re-verification period, a confirmation nobody used for 730 days expires. Why: every record needs an expiry for M2, a fixed far date would be an arbitrary forced re-verification, and storage limitation (GDPR Art. 5(1)(e)) favours deleting what nobody uses. Price: someone who has not used any of the tenant's apps for two years verifies again. Set `inactivityDays: null` to keep the far date instead.
- `euCertifiedOnly` and `zkpOnly` profile switches for K1 and K2 (6.2).

- `complaintContact` as a required tenant setting for K3 (7.3).
- Cost counters and statistics in MongoDB, `herodes stats` instead of a metrics endpoint (5.4, 5.6).

Added in milestone 5, proposed by spike 1D (`docs/findings/double-blind-kids-act.md`), **for Chris to keep or veto**:

- A `doubleBlind` method field and a `doubleBlindOnly` profile switch (6.1, 6.2), for porn services in France (Arcom) and Italy (AGCOM 96/25), which require a double-blind option. Price: one more switch; no profile uses it unless the operator sets it.
- A per-app `rememberConfirmations: false` (8.1): the app neither stores confirmations nor uses any, so the person verifies every time and a lookup is always `not_confirmed`; blocks still apply. For the conservative reading of AGCOM's "no recognition of a returning user" rule. Default `true`, as specified.

Made in milestone 5, small and reversible:

- The configuration also takes `timing` (latency floors, defaults 150 + 50 ms for the token endpoint and 250 + 50 ms for lookup and delete) and `derivation` (`concurrency` 2, `queue` 16); `smtp` is optional until email confirmation exists (milestone 6). A plain-http `publicUrl` is accepted only on `127.0.0.1` or `localhost`, for development.
- Hosted pages of a running flow are plain server-rendered HTML in milestone 5; milestone 6 replaces them with the React pages.
- The busy answer of the API is `503 {"error":"temporarily_unavailable"}`.
- The mock driver confirms anyone, so the server registers it only with `HERODES_ENABLE_MOCK_DRIVER=true`; without it, a configuration naming `mock` is refused at start.
- Flow writes replace the stored flow only while it exists, and finishing deletes it first: a request that loaded the flow before another finished it cannot bring it back, so a flow issues exactly one code. An outcome carries the reference handle of its attempt, and only the attempt the flow waits for is applied.

Made in milestone 6, small and reversible:

- `form-action` on flow pages includes the return URI's origin (7.1); without it, Chromium blocks every exit that follows a button. Hand-overs to another origin go through a self-advancing page; flow POSTs from another origin are refused (7.1).
- `smtp` is required per tenant (fail closed): every flow without a vouched `subject` needs it. The SMTP URL, credentials included, comes from the environment variable `smtp.urlEnv` names (`smtp://` or `smtps://`). `compose.yaml` adds a Mailpit for local development.
- One flow sends at most 3 codes; the per-address limit across flows (5.1) comes with the rate limits in milestone 7. Both the send count of a flow and the attempt count of each code live in Redis (`INCR`), so parallel requests share the limits. The SMTP transport requires TLS (`smtps://`, or STARTTLS on `smtp://`) and times out after seconds; the URL may carry no parameter except `requireTLS=false`, for a local mail catcher only.
- An address the person types or an app names in `confirm_email` must be one plain `local@domain.tld` address (no lists, display names or control characters); a pushed request with any other `confirm_email` is `invalid_request`. The code page offers "Use another address" unless the address came from the app.
- The pages are React rendered on the server with `renderToStaticMarkup` (no hydration) and Tailwind compiled at build time; the stylesheet and the waiting page's script are served from `/assets/` under content-hashed names. The waiting page polls `GET /t/<tenant>/f/status` (`{"done":true|false}`) every 2 s and refreshes itself every 5 s without JavaScript.
- A stale `start` link shows "This link has expired" without clearing the flow cookie, so it does not end a flow running in another tab.
- The wallet page (QR, deep link) comes with the `eudi` driver (milestone 9) and the deletion page with milestone 7; v1 shows no "Confirmed" page, because confirmed redirects at once.
