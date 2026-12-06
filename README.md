# Herodes

Herod ordered the children killed; this service only turns them away. The name is deliberate: under EU rules on protecting minors online, a small provider cannot carry the duties that come with under-18 users, so its products are for adults only, harmless or not. Herodes is the one place that carries that decision, so no product has to think about age again.

Herodes is a small self-hosted service that answers one question for any number of apps: **is the person behind this identifier a verified adult?** Apps hand the person to Herodes, Herodes lets them prove their age through a pluggable proof source (EU age verification app, EUDI wallets, Yoti, Didit), keeps only the result, and gives the app a signed `confirmed` or `not_confirmed`. Nothing more.

Status: **0.1.0 in preparation**. All eleven milestones of the [plan](docs/plan.md) are built: the DAC v1 contract with schemas, vectors, reference client and conformance suite; the storage formats; the core with the whole DAC API; the hosted pages with email codes; abuse and cost protection; statistics, deletion and the operator CLI; the example app; the drivers `eudi` (EU age verification app and EUDI wallets through the official verifier), `yoti` and `didit`; the Komodo stack and the operator documentation. Before relying on it, read [Known gaps in 0.1.0](#known-gaps-in-010).

| Document | What it is |
|---|---|
| [PROJECT-BRIEF.md](PROJECT-BRIEF.md) | Intent and Chris's decisions, with reasons |
| [docs/spec.md](docs/spec.md) | The service specification |
| [docs/plan.md](docs/plan.md) | Implementation plan in milestones (approved) |
| [CHANGELOG.md](CHANGELOG.md) | Changes per release |
| [spec/dac-v1.md](spec/dac-v1.md) | Delegated Age Check v1, the app contract (MIT) |
| [spec/v1/](spec/v1/README.md) | DAC v1 JSON Schemas and test vectors (MIT) |
| [packages/dac-client/](packages/dac-client/README.md) | Reference client for apps (MIT) |
| [packages/dac-conformance/](packages/dac-conformance/README.md) | Conformance suite for DAC services and clients (MIT) |
| [docs/integration.md](docs/integration.md) | Integrating an app: gates, the five sign-in cases, lookup |
| [apps/example-app/](apps/example-app/README.md) | Example app with a sign-up and an existing-account gate (MIT) |
| [config/herodes.example.yaml](config/herodes.example.yaml) | Example configuration (mock driver; `eudi`, `yoti`, `didit` commented) |
| [docs/copy.md](docs/copy.md) | Text of the blocking and hosted pages |
| [docs/deployment.md](docs/deployment.md) | Running Herodes: Komodo stack, the eudi sidecars, secrets, backups, staging |
| [docs/security.md](docs/security.md) | Formats, derivation, signing, threat model and residual risks |
| [docs/processing.md](docs/processing.md) | Description of processing for operators (GDPR Art. 30 input) |
| [docs/dpia-template.md](docs/dpia-template.md) | DPIA template for operators (GDPR Art. 35) |
| [docs/reviews/](docs/reviews/) | Blue-team reviews and the independent cryptography review |

## Development

Tools are pinned in `mise.toml` (Bun, Node, pnpm); `mise install` sets them up.

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm build && pnpm test
pnpm --filter @herodes/server test     # the DAC API and the hosted pages (needs MongoDB and Redis, see CLAUDE.md)
pnpm e2e                               # the browser flow in Chromium (once: pnpm --filter @herodes/e2e exec playwright install chromium)
pnpm --filter @herodes/core test       # configuration, keys, answers, semaphore, statistics (needs MongoDB)
pnpm --filter @herodes/spec test       # DAC schemas against their vectors
pnpm --filter @herodes/dac-client test # reference client against the vectors and a fake service
pnpm --filter @herodes/dac-conformance test   # client suite against the reference client and broken clients
pnpm --filter @herodes/example-app test       # the five sign-in cases of docs/integration.md
bun run scripts/generate-dac-vectors.ts   # regenerate spec/v1/vectors (format changes only, with a new version)
pnpm --filter @herodes/formats test    # storage formats against packages/formats/vectors/v1
bun run scripts/generate-format-vectors.ts   # regenerate them (format changes only, with a new version byte)
```

## Configuration

One YAML file (`HERODES_CONFIG`, default `/config/herodes.yaml`), validated against [packages/core/src/config/schema.json](packages/core/src/config/schema.json) at start: anything invalid and the server refuses to start (spec 8.1). `herodes check-config` runs the same checks. Secrets are never in the file, only the names of the environment variables that hold them. A test checks that every key of the schema appears in this table.

| Key | Required | Default | Meaning |
|---|---|---|---|
| `publicUrl` | yes | | The neutral public origin, e.g. `https://age.example.org`; no path, no trailing slash; `http` only for loopback. |
| `timing.tokenFloorMs`, `timing.tokenJitterMs` | no | 150, 50 | Latency floor and jitter of `token` (spec 3.2, DAC 7). |
| `timing.lookupFloorMs`, `timing.lookupJitterMs` | no | 250, 50 | Latency floor and jitter of `lookup` and `delete`. |
| `rateLimits.clientPerMinute` | no | 60 | Browser pages per client address (spec 5.1). |
| `rateLimits.clientApiPerMinute` | no | 1200 | API, metadata, driver callbacks and the status poll, per client address. |
| `rateLimits.startPer10Minutes` | no | 10 | `start` per client address. |
| `rateLimits.parPerMinute`, `rateLimits.tokenPerMinute`, `rateLimits.lookupPerMinute` | no | 600 each | Per app (`lookupPerMinute` counts `lookup` and `delete` together). |
| `rateLimits.codesPerAddressPerHour`, `rateLimits.codesPerClientPerHour` | no | 3, 10 | Code mails per email address and per client address, across every flow and the deletion page. |
| `rateLimits.paidPerClientPerDay`, `rateLimits.paidPerIdentifierPerDay` | no | 10, 3 | Paid sessions started per client address and per identifier per UTC day; a flow starts at most two. Past a limit the flow offers no paid method, so one person cannot use up the cost cap. |
| `derivation.concurrency`, `derivation.queue` | no | 2, 16 | Concurrent Argon2id derivations and waiting ones; beyond that "busy" (spec 4.2). Each running derivation takes 64 MiB. |
| `tenants.<t>` | yes | | A tenant: one legal entity, `[a-z0-9-]{1,32}`, in URLs as `/t/<t>/`. Nothing is shared between tenants. |
| `tenants.<t>.operator` | yes | | The operator's name, shown on the hosted pages. |
| `tenants.<t>.regulation` | yes | | The rule the blocking page names (`{regulation}`, spec 7.2); no default by design. |
| `tenants.<t>.complaintContact` | yes | | An https URL or mail address for complaints about a result (spec 7.3, GDPR Art. 22). |
| `tenants.<t>.privacyUrl` | yes | | The operator's privacy notice (https), linked from the footer of every hosted page (GDPR Art. 13); [processing.md](docs/processing.md) lists what it must say. |
| `tenants.<t>.imprintUrl` | no | `null` | The operator's imprint (https), linked from the footer when set. Austrian and German operators need one. |
| `tenants.<t>.feedbackUrl` | no | `null` | Link on the blocking page for feedback, or `null`. |
| `tenants.<t>.secretEnv` | yes | | Environment variable holding the tenant secret (32 bytes, base64url; `generate-secret`). Losing it means everyone verifies again. |
| `tenants.<t>.signingKeysEnv` | yes | | Environment variable holding the signing key set (`generate-signing-key`), states `next`, `active`, `retired`. |
| `tenants.<t>.smtp.urlEnv` | yes | | Environment variable holding the SMTP URL for code mails (`smtps://`, or `smtp://` with STARTTLS). |
| `tenants.<t>.smtp.from` | yes | | Sender address of the code mails. |
| `tenants.<t>.reverifyDays` | no | `null` | Days after which a confirmation must be repeated, or `null` (off). |
| `tenants.<t>.inactivityDays` | no | 730 | A confirmation unused this long expires; `null` with `reverifyDays: null` means 3650 days (spec 4.3). |
| `tenants.<t>.paidBlockDays` | no | `null` | After a `not_adult`, paid methods stay blocked this many days instead of the 24 hours of free ones, or `null` (spec 5.3). |
| `tenants.<t>.drivers.<driver>` | yes | | Driver configuration (`eudi`, `yoti`, `didit`, `mock`; see below). A driver without configuration is not loaded. |
| `tenants.<t>.drivers.<driver>.costCap.perDay`, `.costCap.perMonth` | for paid drivers | | Paid sessions per UTC day and month; required for every driver with paid methods (spec 5.4). |
| `tenants.<t>.apps.<a>` | yes | | An app of the tenant, `[a-z0-9-]{1,32}`. |
| `tenants.<t>.apps.<a>.product` | yes | | Product name on the hosted pages. |
| `tenants.<t>.apps.<a>.maliciousCompliance` | yes | | Blocking page variant (spec 7.2): `true` for the adult-only-because-of-the-rules text. |
| `tenants.<t>.apps.<a>.rememberConfirmations` | no | `true` | `false`: no confirmation is stored or used for this app; the person verifies every time (AGCOM 96/25). Blocks still apply. |
| `tenants.<t>.apps.<a>.keys[].kid`, `.keys[].jwk` | yes | | The app's public ES256 keys (`dac-client generate-app-key`), 1 to 8; a private part is refused. The `jwk` holds `kty` (`EC`), `crv` (`P-256`), `x`, `y`. |
| `tenants.<t>.apps.<a>.returnUris` | yes | | Registered return URIs, exact match, https (http only on loopback), at most 512 characters. |
| `tenants.<t>.apps.<a>.defaultProfile` | yes | | Profile used when a request names none. |
| `tenants.<t>.apps.<a>.profiles.<p>.methods` | yes | | Methods in display order (`driver:method`). |
| `tenants.<t>.apps.<a>.profiles.<p>.fallback` | no | none | Methods under "Other ways to confirm your age"; the switches below do not apply to them. |
| `tenants.<t>.apps.<a>.profiles.<p>.euCertifiedOnly` | no | `false` | Refuse to start unless every method is EU-certified and `verified` (spec 6.2). |
| `tenants.<t>.apps.<a>.profiles.<p>.zkpOnly` | no | `false` | Refuse to start unless every method is a zero-knowledge proof. No method qualifies in v0.1.0. |
| `tenants.<t>.apps.<a>.profiles.<p>.doubleBlindOnly` | no | `false` | Refuse to start unless every method is double-blind (France, Italy). |

Environment variables of the server itself:

| Variable | Default | Meaning |
|---|---|---|
| `HERODES_CONFIG` | `/config/herodes.yaml` | The configuration file. |
| `HERODES_MONGO_URL`, `HERODES_REDIS_URL` | none, required | MongoDB 8 and Redis 8 (without persistence). |
| `HERODES_PORT` | 8080 | Listening port. |
| `HERODES_TRUST_PROXY` | `false` | `true` behind exactly one reverse proxy: rate limits count the right-most `X-Forwarded-For` entry. |
| `HERODES_ENABLE_MOCK_DRIVER` | `false` | Registers the mock driver, which confirms anyone. Never in production. |
| `HERODES_VERSION` | the image's `/app/VERSION` | Overrides the version string. |

### Example profiles (spec 6.2)

```yaml
profiles:
  # Free national solutions first; commercial fallback until the EU KIDS Act applies.
  eu:
    euCertifiedOnly: true
    methods: [eudi:av-app, eudi:wallet]
    fallback: [yoti:digital-id, didit:id-document]
  commercial-only:
    methods: [yoti:digital-id, didit:id-document, yoti:age-estimation]
```

**Once the KIDS Act applies** with Art. 28(3) as proposed ("Any age assurance measure shall be zero knowledge proof"), set `zkpOnly: true` on `eu` and remove its `fallback`. In v0.1.0 no method is a zero-knowledge proof (spec 14), so such a profile refuses to start until a release adds the zero-knowledge route; people without a method then see the page with the complaint contact (spec 5.5). `declared` never belongs in an EU profile; `estimated` (age estimation) is transitional for EU use at most. A commercial method enters `eu` `methods` only once its attestation is certified under the EU Age Verification Scheme.

## Running locally

Every merge to `master` publishes `ghcr.io/symphonic-navigator/herodes:master`, signed with cosign; version tags publish `:prerelease`, and `vX.Y.Z` tags also `:latest`. `version.txt` holds the next version.

The server refuses to start without a valid configuration (fail closed). `compose.yaml` runs it with MongoDB, Redis, a local [Mailpit](https://mailpit.axllent.org) for the code mails (read them at http://127.0.0.1:8025) and [`config/herodes.example.yaml`](config/herodes.example.yaml): one tenant `demo` with the mock driver, so no real age check happens. With direnv, `.envrc` sets `COMPOSE_FILE` to build from the checkout; the commands below override it to pull the published image.

```sh
cp .env.example .env
docker run --rm ghcr.io/symphonic-navigator/herodes:master generate-secret                      # → HERODES_DEMO_SECRET
docker run --rm ghcr.io/symphonic-navigator/herodes:master generate-signing-key --kid demo-1    # → HERODES_DEMO_SIGNING_KEYS
COMPOSE_FILE=compose.yaml HERODES_IMAGE=ghcr.io/symphonic-navigator/herodes:master docker compose up -d   # :latest exists from v0.1.0 on
curl http://127.0.0.1:8080/api/version                 # e.g. 0.1.0-pre.12 (abc1234, 2026-12-06T12:00:00Z)
curl http://127.0.0.1:8080/.well-known/dac/t/demo      # tenant metadata (DAC 4.2)
COMPOSE_FILE=compose.yaml:compose.build.yaml docker compose up --build   # build from this checkout
```

### Commands (spec 8.2)

| Command | What it does |
|---|---|
| `serve` | Runs the service (default). |
| `check-config` | Validates the configuration file and its environment, prints `configuration ok` or the rule that failed (never a value). |
| `generate-secret` | Prints a new tenant secret (32 bytes, base64url). |
| `generate-signing-key [--tenant t] [--kid k]` | Prints a signing key set with one active key; the kid defaults to `<tenant>-<date>`. |
| `rotate-secret --tenant t` | Prints a new secret, and warns: every record of the tenant becomes unfindable, everyone verifies again. |
| `stats [--tenant t] [--days n]` | Prints the daily counts per tenant and app (flows started, confirmed, not confirmed, lookups, `no_method`, cap reached); needs only `HERODES_MONGO_URL`. |
| `delete --tenant t --subject s [--app a]` | Deletes what is stored under a subject (`--app` for `account:` subjects); prints the same line whether or not anything existed. |
| `bench-kdf [--runs n]` | Times Argon2id with the format v1 parameters on this host (min, median, p95). |
| `healthcheck` | Exits 0 when the local server answers `/healthz`. |

The configuration file is `HERODES_CONFIG` (default `/config/herodes.yaml`, format in [docs/spec.md](docs/spec.md) 8.1); MongoDB and Redis come from `HERODES_MONGO_URL` and `HERODES_REDIS_URL`; every secret comes from the environment variables the file names, including each tenant's SMTP URL for the code mails (`smtp.urlEnv`, `smtp://` or `smtps://` with credentials). The mock driver confirms anyone, so it exists only with `HERODES_ENABLE_MOCK_DRIVER=true`.

**Behind a reverse proxy, set `HERODES_TRUST_PROXY=true`**, so rate limits count the client address from `X-Forwarded-For` (its right-most entry, the one the proxy adds); without it every request counts as the proxy's address. Never set it when the server is reachable without the proxy, and put exactly one proxy in front (behind a CDN as well, all clients would share one counter). Limits count per process: a restart empties them, so run one instance. Rate limits default to the table in spec 5.1 and can be changed under `rateLimits` in the configuration. Every driver with paid methods needs a `costCap` (`perDay`, `perMonth`), or the server refuses to start; at the cap, paid methods disappear for everyone until the UTC day or month ends. People delete their own record at `/t/<tenant>/delete`.

### The `eudi` driver (spec 6.4)

`eudi:av-app` (the EU age verification app) and `eudi:wallet` (an EUDI wallet's PID) ask for `age_over_18` and nothing else, through the official verifier backend [`av-srv-verifier-endpoint`](https://github.com/eu-digital-identity-wallet/av-srv-verifier-endpoint) running as a sidecar on the stack's internal network (pinned by digest; spike 1A in [docs/findings/eu-verifier-zkp.md](docs/findings/eu-verifier-zkp.md)). Both methods are `verified`, EU-certified and free; v0.1.0 has no zero-knowledge route (spec 14), so both declare `zkp: false` and a `zkpOnly` profile cannot name them. `av-app` counts as double-blind, `wallet` does not (spike 1D).

```yaml
drivers:
  eudi:
    verifierUrl: http://verifier:8080   # the sidecar's internal API; never expose it
    linkScheme: { wallet: openid4vp }   # optional, per method; default openid4vp
    pollMs: 2000                        # optional, 100 to 10000
```

The wallet page shows a QR code first on a desktop and "Open wallet" first on a phone, the other always below. Each attempt opens two sidecar transactions: the QR code's, which Herodes polls, and the same-device one, which the wallet answers by returning to `/t/<tenant>/drivers/eudi/return` and which Herodes reads only with the sidecar's `response_code` and only in the browser whose flow waits on that attempt (the flow cookie names it; the return URL carries no handle of ours, S4). Issuer trust is the sidecar's job: Herodes never sends an `issuer_chain` (the sidecar would trust that instead of its trust sources) and treats any answer from a sidecar in always-accept mode as `failed`. The sidecar needs these settings (`SIDECAR_SETTINGS` in [packages/driver-eudi/src/trust.ts](packages/driver-eudi/src/trust.ts)): `VERIFIER_ALWAYSACCEPTWALLETRESPONSE=false`, `VERIFIER_RESPONSE_MODE=DirectPost`, `VERIFIER_MDOC_REDIRECTURICLIENTIDINDEVICEAUTHHANDOVER=true`, `VERIFIER_MAXAGE=PT30M`, `VERIFIER_PRESENTATIONS_CLEANUP_MAXAGE=PT30M`, `LOGGING_LEVEL_ROOT=ERROR`, plus its public URL, access certificate and trust validator (`VERIFIER_TRUSTVALIDATOR_SERVICEURL`, pointed at the EU AV trusted list): **without a trust validator the sidecar trusts every issuer.** The Komodo stack's `compose.eudi.yaml` wires this up ([docs/deployment.md](docs/deployment.md)). Open attempts live in the server's memory, like rate limits: run one instance. CI tests against a recorded mock of the sidecar; the manual workflow `conformance-eudi.yml` checks the recording against the real image.

### The commercial drivers `yoti` and `didit` (spec 6.5)

Both are hosted flows: the person is sent to the provider ("Taking you to Yoti…"), and comes back to `/t/<tenant>/drivers/<id>/return`. The provider's signed webhook is only a trigger; the driver then reads the result itself with the API key, so duplicate, late or forged webhooks change nothing, and the browser's return reads it too (for the attempt its flow cookie waits on, never for a handle in the URL). Each asks for the bare "over 18" and nothing else, and every method is paid: a `costCap` is required, and the session is counted before it is created at the provider (spec 5.4). An attempt still open after 30 minutes ends `failed`. Open attempts live in the server's memory: run one instance. Secrets come from the environment variables the configuration names.

| Method | Provider check | `assurance` |
|---|---|---|
| `yoti:digital-id` | Yoti app (Digital ID), `age_estimation_allowed: false` | `verified` |
| `yoti:age-estimation` | Selfie age estimation | `estimated` |
| `yoti:id-document` | Document scan | `verified` |
| `didit:id-document` | Workflow "Age Verification (ISO/IEC 27566-1)" | `verified` |
| `didit:age-estimation` | Workflow "Age Estimation (ISO/IEC 27566-1)" | `estimated` |

**Age estimation uses a buffer**: `yoti:age-estimation` asks Yoti for threshold 25 and Didit's estimation workflow must be set to 25 (`estimationThreshold`, 18 to 30), because an estimate has an error of a few years and the Commission's guidelines on Art. 28 DSA accept estimation only with adequate accuracy. Someone between 18 and 25 who fails the estimate gets `failed` (no block) and can use a document or another method. The record still says 18.

None is EU-certified, zero-knowledge or double-blind, so an `euCertifiedOnly`, `zkpOnly` or `doubleBlindOnly` profile can list them only under `fallback`.

```yaml
drivers:
  yoti:
    sdkIdEnv: HERODES_ACME_YOTI_SDK_ID
    keyEnv: HERODES_ACME_YOTI_KEY
    notificationKeyEnv: HERODES_ACME_YOTI_NOTIFICATION_KEY   # Yoti's published notification public key (PEM)
    costCap: { perDay: 20, perMonth: 300 }
    # estimationThreshold: 25   # age-estimation passes only at this estimated age (18 to 30)
    # apiUrl: https://age.yoti.com/api/v1    serviceUrl: https://age.yoti.com    pollMs: 3000
  didit:
    keyEnv: HERODES_ACME_DIDIT_KEY
    webhookSecretEnv: HERODES_ACME_DIDIT_WEBHOOK_SECRET
    workflows:                                 # at least one; each must be its ISO/IEC 27566-1 template
      id-document: 00000000-0000-4000-8000-000000000000
      age-estimation: 00000000-0000-4000-8000-000000000001
    costCap: { perDay: 20, perMonth: 300 }
    # estimationThreshold: 25   # the age-estimation workflow's threshold must equal this (18 to 30)
    # apiUrl: https://verification.didit.me    deleteSessions: true    pollMs: 3000
```

- **Yoti**: sessions of type `OVER`, threshold 18, one method each (never type `AGE`, which returns the real age); `COMPLETE` with `age` 18 is `adult`, `FAIL` is `not_adult` (for `age-estimation` it is `failed`: an estimate below the threshold does not show that someone is under 18, so it does not block them), `ERROR`, `CANCELLED`, `EXPIRED` are `failed`. The notification goes to `/t/<tenant>/drivers/yoti/notify` and is verified against Yoti's RSA-PSS key in its body (`signature`). Set the key from Yoti's [notifications page](https://developers.yoti.com/age-verification/notifications.md).
- **Didit**: only the ISO/IEC 27566-1 age templates are accepted, because only they return the decision without personal data. At start the driver reads each workflow from Didit and **refuses to start** unless it is the template of its method with threshold 18 (if Didit cannot be reached at that moment, the server starts anyway and the check runs before the method's first session; no session is created until it passes); a decision that carries anything like a date of birth, age, name, document number or image ends `failed` all the same. Point the webhook destination at `/t/<tenant>/drivers/didit/webhook`; it is verified with `X-Signature-V2` (or `X-Signature`) and `X-Timestamp` (300 s). `Approved` is `adult`, `Declined` `not_adult` (for `age-estimation` `failed`, as with Yoti), `Abandoned` and `Expired` `failed`; `In Review` waits. Once an attempt ends, its Didit session is deleted (`privacy_erasure`); set the shortest retention in the console as well.

**What is verified so far:** no sandbox account existed when these drivers were built, so CI tests them against provider mocks written from the providers' public API reference ([docs/findings/yoti-didit.md](docs/findings/yoti-didit.md)), not recordings. In particular the shape of Didit's workflow object (template name and threshold) is not documented and is a guess; if it is wrong, the server refuses to start with `didit` rather than accept a workflow it cannot check. Before relying on either driver, add the sandbox keys as repository secrets and run the manual workflow `sandbox-commercial.yml` (secrets listed in its header): it runs both drivers against the real sandboxes (sessions, results, Didit's workflow check and session deletion) and uploads what the providers answered, so the fixtures can be replaced by recordings. It cannot receive webhooks, so the webhook signatures are first checked against real providers on a staging server; until then the browser's return and the poll carry the result even if a signature check were wrong.

## Images and releases

`version.txt` holds the next release's version. Images are built by GitHub Actions, pushed to `ghcr.io/symphonic-navigator/herodes` and signed with cosign (keyless).

| Event | Pushed | Tags |
|---|---|---|
| Pull request | built, not pushed | none |
| Push to `master` | yes | `master`, `sha-<commit>` |
| Tag `vX.Y.Z` | yes | `X.Y.Z`, `X.Y`, `X`, `sha-<commit>`, `latest`, `prerelease` |
| Tag `vX.Y.Z-pre.N` | yes | `X.Y.Z-pre.N`, `sha-<commit>`, `prerelease` |

`:latest` moves only on a release tag. Verify an image:

```sh
cosign verify ghcr.io/symphonic-navigator/herodes:latest \
  --certificate-identity-regexp '^https://github.com/symphonic-navigator/herodes/\.github/workflows/docker\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

The running version is at `/api/version`; the hosted pages never show it.

## Deploy with Komodo

`deploy/komodo/` holds the stack, the same files for staging and production, which differ only in the stack's Environment:

| File | What it adds |
|---|---|
| `compose.yaml` | `herodes`, MongoDB, Redis (no persistence), behind the shared Traefik with access logs, tracing and metrics off for this host; databases on an internal network |
| `compose.eudi.yaml` | The verifier sidecar (only `/wallet/` public, its API internal) and the trust validator with the EU AV trusted list; for the `eudi` driver |
| `compose.wildcard.yaml` | A wildcard certificate, so Certificate Transparency logs do not name the host |

Production follows `:latest`, staging `:prerelease`. Every step, the Environment and the host directories are in [docs/deployment.md](docs/deployment.md). CI renders every combination of the files and runs `compose.yaml` with the mock driver (`deploy/komodo/smoke-test.sh`).

## Known gaps in 0.1.0

- **No zero-knowledge proofs** (Chris's decision, spec 14): the `eudi` methods use plain mdoc through the official verifier. The proposed KIDS Act Art. 28(3) would require ZKP; the route follows once an official verifier supports it.
- **`yoti` and `didit` are verified only against provider mocks** written from the public documentation; run `sandbox-commercial.yml` with sandbox keys and check the webhooks on staging before production use. Didit's workflow check rests on an undocumented object shape and fails closed if it is wrong.
- **The `eudi` sidecars were never started from the build environment** (its network cannot pull their images or reach the trusted lists); run `conformance-eudi.yml` and one real presentation with the EU app on staging before production use.
- **Failed age estimation does not block** (`failed`, not a 24-hour block); open for Chris's decision.
- Argon2id parameters are measured on a laptop and a 1-vCPU container, not yet on the production host (`herodes bench-kdf`, spec 4.2).

## Licenses

| Part | License |
|---|---|
| `spec/` (the DAC contract), reference client, conformance suite, example app | MIT |
| Everything else (the service and its drivers) | AGPL-3.0-or-later |
