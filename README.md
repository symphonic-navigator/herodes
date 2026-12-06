# Herodes

Herod ordered the children killed; this service only turns them away. The name is deliberate: under EU rules on protecting minors online, a small provider cannot carry the duties that come with under-18 users, so its products are for adults only, harmless or not. Herodes is the one place that carries that decision, so no product has to think about age again.

Herodes is a small self-hosted service that answers one question for any number of apps: **is the person behind this identifier a verified adult?** Apps hand the person to Herodes, Herodes lets them prove their age through a pluggable proof source (EU age verification app, EUDI wallets, Yoti, Didit), keeps only the result, and gives the app a signed `confirmed` or `not_confirmed`. Nothing more.

Status: milestones 0 to 9 of the [plan](docs/plan.md): repository, CI and image; the DAC v1 JSON Schemas and test vectors; the reference client `@herodes/dac-client`; the storage formats v1 (`@herodes/formats`); the core with the whole DAC API (`@herodes/core`): configuration, pushed requests, flows, records, codes, signed answers, lookup and deletion; and the **hosted pages** (React rendered on the server, Tailwind) with email confirmation by code, the blocking page in both variants, method choice, waiting and every exit, tested end to end in Chromium; and **abuse and cost protection**: rate limits (spec 5.1, with the code limit per address across every flow and the deletion page), the mandatory cost cap for paid drivers, paid blocks, daily statistics, the hosted deletion page and the operator CLI; the **conformance suite** `@herodes/dac-conformance`, which checks any DAC service or client against the contract (Herodes passes it, in process and in Chromium), and the **example app**, which puts a sign-up and an existing-account gate behind Herodes; and the first real proof source, the **`eudi` driver** (`@herodes/driver-eudi`): the EU age verification app and EUDI wallets through the official verifier sidecar, same-device and by QR code. The **mock driver** (`@herodes/driver-mock`) serves tests and development. The commercial drivers follow in milestone 10.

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
| [config/herodes.example.yaml](config/herodes.example.yaml) | Example configuration (mock driver; `eudi` commented) |
| [docs/copy.md](docs/copy.md) | Text of the blocking and hosted pages |
| [docs/reviews/2026-12-06-blue-team.md](docs/reviews/2026-12-06-blue-team.md) | Blue-team review of the brief |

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

## Running the image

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

The wallet page shows a QR code first on a desktop and "Open wallet" first on a phone, the other always below. Each attempt opens two sidecar transactions: the QR code's, which Herodes polls, and the same-device one, which the wallet answers by returning to `/t/<tenant>/drivers/eudi/return` and which Herodes reads only with the sidecar's `response_code` and only in the browser whose flow waits on that attempt (the flow cookie names it; the return URL carries no handle of ours, S4). Issuer trust is the sidecar's job: Herodes never sends an `issuer_chain` (the sidecar would trust that instead of its trust sources) and treats any answer from a sidecar in always-accept mode as `failed`. The sidecar needs these settings (`SIDECAR_SETTINGS` in [packages/driver-eudi/src/trust.ts](packages/driver-eudi/src/trust.ts)): `VERIFIER_ALWAYSACCEPTWALLETRESPONSE=false`, `VERIFIER_RESPONSE_MODE=DirectPost`, `VERIFIER_MDOC_REDIRECTURICLIENTIDINDEVICEAUTHHANDOVER=true`, `VERIFIER_MAXAGE=PT30M`, `VERIFIER_PRESENTATIONS_CLEANUP_MAXAGE=PT30M`, `LOGGING_LEVEL_ROOT=ERROR`, plus its public URL, access certificate and trust validator (`VERIFIER_TRUSTVALIDATOR_SERVICEURL`, pointed at the EU AV trusted list): **without a trust validator the sidecar trusts every issuer.** The Komodo stack of milestone 11 wires this up. Open attempts live in the server's memory, like rate limits: run one instance. CI tests against a recorded mock of the sidecar; the manual workflow `conformance-eudi.yml` checks the recording against the real image.

Verify an image signature:

```sh
cosign verify ghcr.io/symphonic-navigator/herodes:master \
  --certificate-identity-regexp '^https://github.com/symphonic-navigator/herodes/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Licenses

| Part | License |
|---|---|
| `spec/` (the DAC contract), reference client, conformance suite, example app | MIT |
| Everything else (the service and its drivers) | AGPL-3.0-or-later |
