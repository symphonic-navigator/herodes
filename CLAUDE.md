# CLAUDE.md — Herodes

Self-hosted age verification for small providers. Apps delegate the age check through the Delegated Age Check (DAC) contract. Read `PROJECT-BRIEF.md` for intent and decisions, `docs/spec.md` for the service, `spec/dac-v1.md` for the contract, `docs/copy.md` for page text, and `docs/plan.md` for the milestones.

## Hard rules

1. **Zero knowledge of evidence.** No date of birth, document, face image or raw wallet presentation is stored, logged or passed to the core. The driver API types make it impossible.
2. **Zero logging.** Never print request data: no paths, queries, headers, bodies, client addresses, identifiers, codes, provider references or error messages. Use `logStatic` / `logError` from `apps/server/src/log.ts` only. The no-leak test stays green from the moment it exists.
3. **One bit out.** An app learns `confirmed` or `not_confirmed` and nothing else, by no observable channel.
4. **Nothing readable in browser URLs.** Only `request_uri` and `code` handles.
5. **Tenant separation.** No function takes two tenants; collections `records_<tenant>`, Redis prefix per tenant.
6. **Formats change only with a version.** A format change means a new version byte and regenerated vectors (`bun run scripts/generate-format-vectors.ts`, `bun run scripts/generate-dac-vectors.ts`), never a silent edit.
7. **The real host name never appears in the repository**, not in docs, examples, tests, commits or defaults. Use `age.example.org`.
8. **Secrets and signing keys come from the environment only.** The config file names environment variables.
9. **Fail closed at start.** Invalid config, a paid driver without `costCap`, or a profile violating `euCertifiedOnly` / `zkpOnly` means the server refuses to start.
10. **Hosted pages:** CSP exactly as spec 7.1, no third-party anything, no "Herodes" in any page, title or mail, copy from `docs/copy.md`.
11. **Licenses:** `spec/`, `packages/dac-client`, `packages/dac-conformance`, `apps/example-app` are MIT; everything else AGPL-3.0-or-later. SPDX header in every source file.
12. **The name Herodes is deliberate.** Never soften or rename it.
13. All code, comments, docs and UI text in English.

## Build and test

```sh
pnpm install --frozen-lockfile
pnpm lint          # biome (Markdown is excluded)
pnpm typecheck
pnpm build         # the server bundle apps/server/dist/herodes.js
pnpm test          # from milestone 5 on: MongoDB on 127.0.0.1:27017 and Redis on 127.0.0.1:6379
```

Start the databases for tests:

```sh
docker run -d --name herodes-mongo -p 27017:27017 mongo:8
docker run -d --name herodes-redis -p 6379:6379 redis:8-alpine redis-server --save "" --appendonly no
```

Single suite: `pnpm --filter @herodes/server test`.

Tool versions are pinned in `mise.toml`, `package.json` (`packageManager`), the workflows and the `Dockerfile`; move them together. Actions are pinned by commit SHA, base images by digest.

## Release

Tidesson product shape: `version.txt` holds the next version; GitHub Actions builds `ghcr.io/symphonic-navigator/herodes`, signs with cosign (keyless), and moves `:latest` only on a `vX.Y.Z` tag (`:prerelease` on every version tag, `:master` on every merge). Only when Chris asks for a release:

1. Set the version in `version.txt` and copy the release notes into `CHANGELOG.md` with the date.
2. PR "Release vX.Y.Z", squash merge on all-green.
3. Tag the merge commit (a cloud session cannot push tags; hand Chris the commands):
   `git tag -a vX.Y.Z -m "herodes X.Y.Z" <sha> && git push origin vX.Y.Z`
4. Deploy the Komodo stack on Chris's explicit yes.
