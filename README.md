# Herodes

Herod ordered the children killed; this service only turns them away. The name is deliberate: under EU rules on protecting minors online, a small provider cannot carry the duties that come with under-18 users, so its products are for adults only, harmless or not. Herodes is the one place that carries that decision, so no product has to think about age again.

Herodes is a small self-hosted service that answers one question for any number of apps: **is the person behind this identifier a verified adult?** Apps hand the person to Herodes, Herodes lets them prove their age through a pluggable proof source (EU age verification app, EUDI wallets, Yoti, Didit), keeps only the result, and gives the app a signed `confirmed` or `not_confirmed`. Nothing more.

Status: milestones 0, 2, 3 and 4 of the [plan](docs/plan.md): repository, CI and image with `/healthz` and `/api/version`, the DAC v1 JSON Schemas and test vectors, the reference client `@herodes/dac-client`, and the storage formats v1 (`@herodes/formats`: identifier derivation, encrypted records, sealed flow state) with their vectors. No age checks yet.

| Document | What it is |
|---|---|
| [PROJECT-BRIEF.md](PROJECT-BRIEF.md) | Intent and Chris's decisions, with reasons |
| [docs/spec.md](docs/spec.md) | The service specification |
| [docs/plan.md](docs/plan.md) | Implementation plan in milestones (approved) |
| [CHANGELOG.md](CHANGELOG.md) | Changes per release |
| [spec/dac-v1.md](spec/dac-v1.md) | Delegated Age Check v1, the app contract (MIT) |
| [spec/v1/](spec/v1/README.md) | DAC v1 JSON Schemas and test vectors (MIT) |
| [packages/dac-client/](packages/dac-client/README.md) | Reference client for apps (MIT) |
| [docs/copy.md](docs/copy.md) | Text of the blocking and hosted pages |
| [docs/reviews/2026-12-06-blue-team.md](docs/reviews/2026-12-06-blue-team.md) | Blue-team review of the brief |

## Development

Tools are pinned in `mise.toml` (Bun, Node, pnpm); `mise install` sets them up.

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm build && pnpm test
pnpm --filter @herodes/server dev      # http://127.0.0.1:8080/healthz
pnpm --filter @herodes/spec test       # DAC schemas against their vectors
pnpm --filter @herodes/dac-client test # reference client against the vectors and a fake service
bun run scripts/generate-dac-vectors.ts   # regenerate spec/v1/vectors (format changes only, with a new version)
pnpm --filter @herodes/formats test    # storage formats against packages/formats/vectors/v1
bun run scripts/generate-format-vectors.ts   # regenerate them (format changes only, with a new version byte)
```

## Running the image

Every merge to `master` publishes `ghcr.io/symphonic-navigator/herodes:master`, signed with cosign; version tags publish `:prerelease`, and `vX.Y.Z` tags also `:latest`. `version.txt` holds the next version.

With direnv, `.envrc` sets `COMPOSE_FILE` to build from the checkout; the first command overrides it to pull the published image.

```sh
cp .env.example .env
COMPOSE_FILE=compose.yaml HERODES_IMAGE=ghcr.io/symphonic-navigator/herodes:master docker compose up -d   # :latest exists from v0.1.0 on
curl http://127.0.0.1:8080/api/version     # e.g. 0.1.0-pre.12 (abc1234, 2026-12-06T12:00:00Z)
COMPOSE_FILE=compose.yaml:compose.build.yaml docker compose up --build   # build from this checkout
```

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
