# Herodes — Project Brief

Status: draft v0.7, 2026-12-06, open questions settled with Chris (section 9)
Audience: a Claude Code session that will brainstorm the remaining details, write the spec and plan, and build test-first.

## 1. What this is

Herodes is a small self-hosted service that answers one question for any number of apps: **is the person behind this email address a verified adult?**

Apps send the person to Herodes. Herodes confirms the email address, lets the person prove their age through one of several pluggable proof sources (EU Digital Identity Wallet, EU Age Verification app, Yoti, Didit), remembers only the result, and hands the app a signed answer. Apps never talk to a proof source and never learn anything except "confirmed" or "not confirmed".

### Why it exists

Decided by Chris: from 2027 he expects every service he operates to need age verification under EU rules. Building per-age-group compliance into each product is not feasible for a single developer. So the official line is: **an account means an adult; people under 18 do not exist for these products.** One service carries that decision so that no product ever has to think about age again.

It is also a protest. The blocking page tells visitors plainly that harmless products are closed to under-18s because of the regulation. Hence the name: Herod, the biblical figure. Chris chose it deliberately and explicitly; the README opens with the reason. Do not soften or rename it.

Chris also sees a chance that the contract between apps and Herodes becomes a de facto standard for small providers. That is why the contract is specified separately, versioned, and licensed permissively (section 4). The contract has its own neutral name: **Delegated Age Check (DAC)**. Decided by Chris: it describes the architecture (the app delegates the age check) instead of inventing a brand, works for thresholds other than 18, and does not collide with existing efforts (OpenAge/AgeKey, AAVP, the IETF age-arch draft). The service stays Herodes.

## 2. Goals, non-goals, anti-goals

**Goals**

- One integration for an app: a few lines with the client package, or the documented contract in any language.
- Proof sources are drivers. Adding one must not touch the core.
- Know as little as possible. Store the result, never the evidence.
- Multi-tenant from the start: several legal entities on one installation, strictly separated.
- Self-hosting is the normal case. Another operator (for example a friend's company) can run their own instance with their own settings.
- Adoptable by existing services. Chris intends to offer it to operators of established AI services so they can meet EU requirements without rebuilding their sign-up. It must slot in behind email, OAuth, passkey and password sign-ins alike (3.2).

**Non-goals**

- Not a login or identity service. No user accounts, no sessions for end users beyond one verification flow, no single sign-on. A separate auth service (Eunomia) exists as an idea and may later become an ordinary client of Herodes; do not build towards it.
- No admin web UI in v1. Configuration file plus a CLI.
- No age thresholds other than 18 in v1 behaviour. The stored record carries the threshold as a number so that others can be added later.
- No legal work. Which legal entity registers as wallet relying party, contracts with Yoti or Didit, privacy notices: Chris handles these separately.

**Anti-goals** (would make this a failure even if it works)

- Any record, log line or API answer from which someone can tell that a specific person is a minor.
- Any app learning more than "confirmed / not confirmed".
- Evidence (date of birth, document image, face image, raw wallet presentation) persisted anywhere, including logs and error reports.
- A verification by tenant A being usable or even comparable by tenant B.

## 3. How it works

### 3.1 The flow

1. The app redirects the person to Herodes with a signed request (app id, return URL, state). Herodes first shows the app's blocking page (3.6).
2. Herodes needs an identifier for the person. Two ways:
   - **Herodes confirms it:** it asks for the email address and sends a one-time code.
   - **The app vouches for it:** the signed request carries an identifier the app has already established, and Herodes asks nothing. This covers apps whose users sign in with Google or another OAuth provider (the provider has confirmed the email) and apps that confirm emails themselves.
3. Already confirmed for this tenant: straight back to the app with a signed answer.
4. Otherwise Herodes shows the methods of the profile the app named (3.5). The person picks one.
5. Herodes hands over to the proof source: a QR code or deep link for a wallet (both offered, see below), a redirect to the hosted flow for Yoti or Didit. The person never returns to the app in between; the proof source returns them to Herodes, and reports the result to Herodes server to server.
6. Herodes stores the result and redirects to the app's return URL with a signed answer.
7. The app can ask again later, server to server, whether an email address is confirmed.

**Wallet flow on one device or two.** Decided by Chris: v1 offers both the same-device flow (deep link) and the cross-device flow (QR code). The device only picks which one is shown first: the deep link on a phone, the QR code on a desktop; the other is always offered as a link below. Why: nobody loses access because a guess about their device was wrong, and the verifier backend is expected to support both (confirm in section 7).

The app therefore knows exactly two URLs: Herodes' start address and its own return URL. All provider-specific return and webhook URLs belong to Herodes and its drivers.

### 3.2 What is stored

One collection, one record shape for both outcomes, so that the existence of a record reveals nothing:

- Lookup id and content key are both derived from one Argon2id run over the typed identifier (see below; for email, the normalised address) plus a per-tenant server secret that lives outside the database.
- Content, encrypted with that key:
  - confirmed: threshold passed (18), when, method, provider and assurance label, profile used
  - not confirmed: blocked until (timestamp), and optionally "paid methods blocked until"
- Blocks expire and delete themselves (TTL).

Decided by Chris after discussion: derive from email plus server secret with a slow KDF rather than a plain hash, and make both outcomes look identical in the database. Why: if database and secret both leak, address lists can only be tried slowly, and a record's existence no longer tells an adult from a rejected attempt. Price: 50 to 100 ms and some memory per lookup, which the IP rate limit already bounds.

Email normalisation is fixed and boring: trim, lower-case, nothing else. No provider-specific tricks.

Rotating a tenant's server secret makes all its records unfindable. Document this as "everyone verifies again"; do not build migration for it in v1.

**Hard constraint:** everything at rest is encrypted. Server secrets and signing keys come from the environment or mounted secrets, never from the database or the repository.

**Identifiers are typed.** Decided by Chris: Herodes must fit behind whatever sign-up and sign-in an app already offers, so that existing services can adopt it without changing how people create accounts. His two reference cases are real sign-in pages: one offers email code, Google, GitHub, passkey and password or sign-in token; the other email with password, and Google. Where the app has already established who the person is, the email-code step falls away. Three identifier types:

- `email:<address>` — whenever a confirmed email exists. Preferred, because it is the only type that works across all of a tenant's apps.
- `<provider>:<subject>` — the stable subject a sign-in provider issues, for sign-ins that yield no usable email (hidden, unverified, or a relay address).
- `account:<opaque id>` — the app's own account id, for sign-ins with no email and no provider at all (passkey only, password or token only). Scoped to that one app.

The type is part of the derivation input. Consequences to state in the spec:

- A confirmation is reused across a tenant's apps only where they present the same identifier. Email works across everything; a provider subject works across apps that use that provider; an account id works in its own app only.
- An app-vouched identifier is trusted because the request is signed by the app's server-side key. Such requests must never be created in the browser.
- Herodes itself offers no OAuth sign-in. The app signs people in; Herodes only receives the result.
- Named cases the reference client must cover, each with a worked example and a test: **Google** (email is confirmed by the provider: pass `email:`), **Discord** (email only with the email scope and only sometimes verified: pass `email:` when Discord reports it as verified, otherwise `discord:<user id>`), **GitHub** (email may be private: pass a verified primary email when available, otherwise `github:<user id>`), **email with code or password** (pass `email:` once the app has confirmed it), **passkey or token only** (pass `account:<id>`).

### 3.2a Where the gate sits in an app

The reference client supports two moments, because adopters have existing users:

- **At sign-up:** no account is created until Herodes has answered `confirmed`.
- **For existing accounts:** at the next sign-in the person is sent through Herodes once. The app decides whether there is a grace period; the client exposes this as configuration and does nothing clever on its own.

In both cases the order is: the app signs the person in or collects the sign-up, then calls Herodes with the identifier it now vouches for.

### 3.3 What the app gets

Only `confirmed` or `not_confirmed`, plus the echoed state and a timestamp, signed. No reason, no method, no threshold. Decided by Chris: no app should ever know that a child is behind an address.

Format, decided by Chris:

- The answer is a compact JWS signed with **ES256**, one signing key per tenant, public keys as a JWKS at a fixed `/.well-known/` address. Why ES256: every JWT library in every language supports it; EdDSA still needs extra packages in some ecosystems.
- Claims: `iss`, `aud` (the app id), `iat`, `exp`, `jti`, `state`, `result`. Nothing else.
- Lifetime **5 minutes**, single use: the app checks `state` and rejects a `jti` it has seen. Lasting knowledge comes from the lookup, not from keeping answers.
- The **server-to-server lookup takes the typed identifier itself**, in a request signed by the app, and returns a signed answer of the same shape. Why not a value derived by the client: Herodes needs the identifier for its own Argon2id derivation with the tenant secret anyway, and a client-side hash would only add a new value that is comparable across tenants and weaker than the server's derivation.

### 3.4 Abuse and cost protection

Decided by Chris:

- Email code before anything that costs money or effort, unless the app vouches for the identifier (3.1). Chris's view: with a sign-in provider in front, the spam barrier already exists. The IP limit, the paid block if configured (keyed on the identifier) and the cost cap still apply in that case.
- IP-based rate limiting on every public endpoint.
- ~~After a result of "not old enough", that email is blocked for 24 hours.~~ Changed by Chris after the second blue-team review (MF1): free methods are never blocked, because the block let a vouching app learn of a recent failure. Aborted flows, technical failures and provider outages never blocked.

Per tenant, both configurable:

- **Cost cap** (Chris's default): a daily and monthly ceiling on paid verifications. When reached, only free methods are offered, for everyone, until the window resets. No extra mark on individuals. Decided by Chris: the cap counts verifications, not money, and is a **required setting** for every paid driver; a paid driver without a cap is not loaded (fail closed). The example configuration shows 20 per day and 300 per month. Why: no built-in number fits every contract, provider prices change, and an operator should never learn the cap from an invoice.
- **Longer block for paid methods after a failure** (off by default; another operator may prefer it): after "not old enough", paid methods stay unavailable for that email for a configurable period, while free methods return after 24 hours. Price: a weak "someone failed here before" mark lives longer.

Also per tenant, off by default: **re-verification period** for confirmed records. Reason for having the switch: email addresses get reassigned, and regulation may demand it later.

Deletion on request: a person enters their email, confirms by code, the record is removed. For provider-subject identifiers the request comes through the app, signed, since Herodes cannot confirm such an identifier itself.

### 3.5 Profiles and methods

**Herodes does no geolocation.** Decided by Chris: whether a visitor is sent to Herodes at all, and under which rules, is the calling app's business; the simplest way for an operator is to geo-gate the invocation on their side. That is out of scope here. Why: it keeps Herodes small, keeps location data out of it, and every operator already has their own idea of where they must gate.

What Herodes offers instead: each app has one or more named **profiles**, each an explicit list of allowed methods. The signed request names the profile (default if omitted). An operator who needs different rules for different places defines a profile per place and picks one when calling. A profile names method and provider, not just provider, because some jurisdictions accept only certain methods of the same provider.

Every method carries an **assurance label** (`declared`, `estimated`, `verified`): self-declaration is `declared`, facial age estimation `estimated`, wallet and document checks `verified`. The label is descriptive only. It is stored with the record and shown in the documentation, so an operator can see what kind of proof stands behind a confirmation and re-verify by label if a jurisdiction stops accepting one. Profiles stay explicit lists of methods; there is no "minimum level" mechanism. Decided after Chris asked what the lower levels are good for: for the strict EU cases only `verified` counts, so the lower labels matter only in regions where the operator chooses a lighter gate, and an explicit list says that more plainly than a threshold.

**Drivers are switched on per tenant and per app.** A driver without configuration is not loaded; an operator can run with a single driver. Which methods of an enabled driver are offered is again configuration.

A possible later driver with the `declared` label is the age range some sign-in providers expose (Google's People API has one); not part of v1.

Example profiles to ship in the documentation, matching what Chris intends for his own apps: `eu` (wallet and EU age verification app, a commercial provider as the alternative) and `commercial-only` (for places where only a commercial provider applies). Which visitor gets which profile, or none, is decided by the app.

### 3.6 The two blocking pages

Herodes shows a blocking page as the first step of the flow. Decided by Chris: the variant is chosen **per app in Herodes**, because one installation serves several apps with different needs. It is a setting in the app's configuration in Herodes, and the signed request may override it. The reference client only redirects. One value picks the text:

- `MALICIOUS_COMPLIANCE: true` — for harmless products: the product itself would be no problem, but EU regulation makes offering it to under-18s too complicated, so even this is 18+ only.
- `MALICIOUS_COMPLIANCE: false` — for products with content or functions that really are age-restricted: and here too, everything under 18 is too risky for us.

The page names the regulation concretely and stays factual; the bite is in the fact, not in the wording. The regulation is a required setting per tenant with no default, because what binds an operator differs (DSA Article 19 exempts small providers today; the proposed EU KIDS Act removes that exemption) and the page only works if it is true. The docs ship snippets, see `docs/copy.md`. The variable name stays as written.

The copy for both blocking pages and all hosted pages is in `docs/copy.md`. Chris accepted the draft; it gets a final polish before the first release. One claim in it (each method reveals only whether the person is 18 or older) depends on the provider findings in section 7.

## 4. Approaches considered

**How apps talk to Herodes**

- *Own lean contract* — chosen. Signed request, signed answer, public keys at a fixed address, a server-to-server lookup. Built from standard pieces (JWS, JWKS); nobody invents cryptography. Why: small surface, says exactly what it does.
- *Herodes as an OIDC provider* — rejected. Ready-made libraries everywhere, but it drags in login semantics and a stable subject identifier, which is precisely the cross-app link this design avoids.

**How proof sources attach**

- *Drivers in the same process* — chosen. One interface, one package per provider, each driver brings its own callback routes. One deployment, easy to test.
- *Drivers as separate HTTP services* — rejected for v1. More moving parts and a second trust boundary for no present need.

**Wallet cryptography** — the one exception to "everything in TypeScript". Verifying wallet presentations (credential formats, certificate chains, revocation) is the only heavy cryptography in the project. Chosen: the EUDI driver is TypeScript like the rest but delegates verification to the EU's open-source verifier backend running as a sidecar container. The build starts with a short spike: is there a TypeScript library mature enough to replace the sidecar? Report the finding to Chris before deciding; default is the sidecar.

## 5. Shape of the repository

TypeScript monorepo, pnpm workspaces. Suggested layout; the builder may adjust names:

```
spec/                 the DAC contract: versioned document, JSON schemas, vectors    (MIT)
packages/client/      reference client for apps                                      (MIT)
packages/core/        flow, storage, profiles, rate limiting, cost cap               (AGPL-3.0-or-later)
packages/driver-eudi/         wallet + EU age verification app                       (AGPL)
packages/driver-yoti/                                                                (AGPL)
packages/driver-didit/                                                               (AGPL)
packages/driver-mock/         always-pass / always-fail, for tests and local runs    (AGPL)
apps/server/          the deployable service incl. hosted and blocking pages         (AGPL)
apps/example-app/     a tiny app using the client, both blocking-page variants       (MIT)
```

Licensing decided by Chris: the service is AGPL-3.0-or-later; the contract and the reference client are MIT, so that anyone can integrate or reimplement without copyleft obligations. Each package carries its own LICENSE file; the root README has a table.

Stack: Node, TypeScript strict, MongoDB, React with Tailwind for the hosted pages. UI, examples and documentation in English. Mail via SMTP from configuration.

Set the project up as a **Tidesson type application, shape "product"**: `version.txt`, CI, images to GHCR, staging and production stacks behind the shared Traefik, `/healthz`, `/api/version`. The public host name is neutral (for example `age.<domain>`): the name Herodes is for the repository, not for the address bar or the wallet's consent dialog.

## 6. Constraints

Hard (security, data, public contract):

- The anti-goals in section 2.
- Encryption at rest and secret handling as in 3.2.
- Tenant separation: separate secrets, separate signing keys, separate provider credentials, no cross-tenant query path.
- The contract is public from the first release. Version it; breaking changes need a new version.
- Provider webhooks are authenticated the way each provider specifies; an unauthenticated callback never changes state.
- No evidence in logs. Log events, not payloads.

Soft (stop and ask if one makes a fix many times bigger):

- Everything in TypeScript, apart from the wallet sidecar.
- No admin UI.

## 7. Verify before building on it

This brief was written from a strategy conversation. These points were **not** checked against current documentation and must be confirmed in the first phase:

- The current EU Age Verification Blueprint and its verifier backend: repository, interface, whether verifiers need registration.
- The state of relying-party registration and access certificates for the EUDI Wallet (in Austria no registrar was published as of October 2026). Until real certificates exist, develop against the blueprint's demo setup and public sandboxes. The driver must take certificates from configuration so that going live is a configuration change.
- Yoti and Didit: current APIs, hosted-flow and webhook mechanics, which methods each offers, and whether results can be requested as a bare threshold answer without evidence being returned at all. If a provider insists on returning evidence, the driver discards it in memory and the finding goes to Chris.
- Which jurisdictions demand "double-blind" verification, and whether the chosen provider variant satisfies it.
- The EU KIDS Act (COM(2026) 681, in Council and Parliament as of December 2026): whether Article 29 requires exclusive use of certified EU age verification solutions, whether Article 28 makes zero-knowledge proofs mandatory, and the application date. The outcome decides which drivers may appear in the `eu` profile (see the blue-team review, K1 to K5).

## 8. How to work

- Brief → brainstorm the open points with Chris → spec → Chris approves the spec → written plan → build.
- A failing test before each task's code. A review per task. Evidence for every "done".
- Write Chris's reasons next to his decisions in the spec, as this brief does.
- The contract comes first: spec document, schemas and test vectors, then the client and the server against them. A conformance test suite that any implementation can run is part of v1.
- Have the cryptographic design (key derivation, record format, signing) reviewed independently before the first release.
- Open the pull request yourself when a unit is ready and green. Merging, tagging and deploying are Chris's.

## 9. Settled in the brainstorm (2026-12-06)

1. Contract name: Delegated Age Check (DAC). See section 1.
2. Answer format: ES256 JWS, 5 minutes, single use; the lookup takes the typed identifier. See 3.3.
3. Wallet flow: both same-device and cross-device; the device picks the default. See 3.1.
4. Copy: `docs/copy.md`, accepted as a draft; the blocking-page variant is chosen per app in Herodes. See 3.6.
5. Cost cap: required per paid driver, counted in verifications, example 20 per day and 300 per month. See 3.4.

A blue-team review of this version, including a check against current EU requirements, is in `docs/reviews/2026-12-06-blue-team.md`. Its must-fix items (M1 to M5) and the KIDS Act consequences (K1 to K5) go into the spec.

Nothing is open. The spec is `docs/spec.md` with the contract in `spec/dac-v1.md`; next step per section 8: Chris approves the spec, then the plan.
