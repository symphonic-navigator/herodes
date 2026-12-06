# Deploying Herodes

This guide covers a public installation behind Traefik, run as a Komodo stack, the Tidesson shape shared with afuera. All examples use `age.example.org`; the real host name belongs only in your private deployment configuration (the Komodo Environment and the configuration file on the host), never in this repository.

Herodes is one process per installation: rate-limit counters and open driver attempts live in its memory. Run one instance.

## 1. Before the first deploy

1. **Choose a neutral host name.** It appears in the address bar and in wallet consent dialogs (spec 2.4). Not "herodes".
2. **DNS**: an `A` (and `AAAA`) record for the host, pointing at the server.
3. **Choose the certificate shape** (section 5) before the first deploy: a certificate requested once for the host name is in the public CT logs for good.
4. **Generate each tenant's secret and signing keys** and store them in your password manager and an offline backup:

   ```sh
   docker run --rm ghcr.io/symphonic-navigator/herodes:latest generate-secret
   docker run --rm ghcr.io/symphonic-navigator/herodes:latest generate-signing-key --tenant acme
   ```

   The secret keys every record of the tenant. If it is lost or changed, every record becomes unfindable and everyone verifies again (spec 4.5). There is no other way, by design.

5. **An SMTP account** per tenant for the code mails (`smtps://` or `smtp://` with STARTTLS), sending from the tenant's own domain.
6. **The apps' public keys**: each app generates its key pair with `dac-client generate-app-key` and sends you the public JWK and its return URIs ([integration.md](integration.md)).

## 2. The configuration file

Write `herodes.yaml` (format in the README's [Configuration](../README.md#configuration) table and spec 8.1) into a directory on the host, for example `/srv/herodes/config/herodes.yaml`, readable by the container user (uid 1000). It names the host (`publicUrl`) and therefore stays out of the repository. Check it before deploying:

```sh
docker run --rm --env-file /path/to/env -v /srv/herodes/config:/config:ro \
  ghcr.io/symphonic-navigator/herodes:latest check-config
```

`check-config` prints `configuration ok` or the rule that failed, never a value. The server applies the same checks at start and refuses to start on any failure: an invalid file, a missing environment variable, a paid driver without `costCap`, a profile that breaks `euCertifiedOnly`, `zkpOnly` or `doubleBlindOnly`.

For an EU-facing adult service, start from the `eu` example profile in the README and read the note on `zkpOnly` next to it.

## 3. The stack

`deploy/komodo/compose.yaml` runs herodes, MongoDB and Redis. In Komodo, create a stack from this repository with run directory `deploy/komodo` and file `compose.yaml` (plus the extra files below). Paste `.env.example`'s Komodo section into the stack's **Environment** and fill in at least:

```
APP_HOST=age.example.org
APP_ROUTER=herodes
HERODES_CONFIG_DIR=/srv/herodes/config
HERODES_ACME_SECRET=...
HERODES_ACME_SIGNING_KEYS=[...]
HERODES_ACME_SMTP_URL=smtps://...
```

and every other variable your `herodes.yaml` names. Komodo writes the Environment to `.env` in the run directory; the herodes container reads the whole file (`env_file`), because the variable names are yours. So keep nothing in that Environment that herodes must not see.

Staging uses the same files with its own Environment: `APP_ROUTER=herodes-staging`, `HERODES_IMAGE=ghcr.io/symphonic-navigator/herodes:prerelease`, its own host, its own tenant secrets and keys, and sandbox keys for the commercial providers. Never share a tenant secret or signing key between staging and production.

What the stack does:

- No published ports. Traefik is the only way in, which is what `HERODES_TRUST_PROXY=true` (set by the stack) relies on: rate limits count the right-most `X-Forwarded-For` entry. Put exactly one proxy in front; a CDN before Traefik would make all clients share one counter.
- Networks: `default` is internal (MongoDB, Redis, the sidecars' APIs, no route out); `egress` lets herodes reach SMTP and the commercial providers; `traefik-proxy` is the way in.
- Redis runs with `--save "" --appendonly no`: pushed requests, codes, flow state and rate-limit counters exist only in memory. A restart aborts running flows; people start again.
- MongoDB keeps records, cost counters and daily statistics in the `mongo-data` volume. Records are ciphertext under per-identifier keys; without the tenant secret they cannot be tied to anyone.
- herodes runs read-only, without capabilities, as a non-root user, with 512 MiB (each running Argon2id derivation takes 64 MiB; the semaphore allows two by default).

CI renders every combination of the stack files and runs `compose.yaml` with the mock driver (`deploy/komodo/smoke-test.sh`).

## 4. The eudi sidecars

The `eudi` driver (the EU age verification app and EUDI wallets) needs the official verifier backend and a trust validator. Add `compose.eudi.yaml` to the stack's files. It adds:

- `verifier`: `av-srv-verifier-endpoint`, pinned by digest. Herodes talks to its API at `http://verifier:8080` on the internal network (set `drivers.eudi.verifierUrl: http://verifier:8080`). Traefik routes only the wallet-facing paths (`/wallet/request.jwt/…`, `/wallet/direct_post/…`, `/wallet/public-keys.json`) on the same host; the API under `/ui/` is never public. Herodes's own paths never start with `/wallet/`.
- `trust-validator`: `eudi-srv-trust-validator`, pinned by digest. The verifier asks it about every issuer certificate; the URL is fixed in the stack file. **Without a trust validator the verifier trusts every issuer**, so the stack never runs one without the other, and the verifier's default always-accept mode is switched off there too (`SIDECAR_SETTINGS` in `packages/driver-eudi/src/trust.ts`).

Both log at `ERROR` only and have the `none` log driver: the verifier would otherwise log transaction ids and response codes.

Prepare a host directory, for example `/srv/herodes/eudi`, readable by the sidecars, and set `HERODES_EUDI_DIR` to it. It holds:

| File | What it is |
|---|---|
| `verifier.jks` | The verifier's access certificate and key, used to sign request objects. It cannot be self-signed. With client id prefix `x509_san_dns` (the default), the certificate's SAN must be the host name. |
| `trust-validator.properties` | Trust sources. Start from `deploy/komodo/eudi/trust-validator.properties.example`: the EU AV trusted list for `eudi:av-app` (use case `age-verification`) and, only if a profile offers `eudi:wallet`, the PID providers' list. A source left out means that method's presentations are never trusted. |
| The keystores that file names | Certificates that sign the trusted lists, so the validator checks each list's signature. |

Environment of the stack for these files: `HERODES_EUDI_DIR`, `HERODES_VERIFIER_KEYSTORE_PASSWORD`, `HERODES_VERIFIER_KEY_PASSWORD`, optionally `HERODES_VERIFIER_KEY_ALIAS` (default `access_certificate`), `HERODES_VERIFIER_SIGNING_ALGORITHM` (default `ES256`), `HERODES_VERIFIER_CLIENT_ID_PREFIX` (default `x509_san_dns`).

Production uses the production AV trusted list on the Commission's eIDAS dashboard; development and staging the acceptance list with its test issuers. **Never point production at the acceptance list**: a test trust anchor accepts test issuers and bypasses the whole trust framework (AV threat model T-23). The AV profile needs no relying-party registration; national wallets (`eudi:wallet`) may come with registration rules of their own.

**Not yet verified end to end.** The build environment could neither pull the sidecar images nor reach the trusted lists, so these files rest on the upstream READMEs and source. Before production: run the manual workflow `conformance-eudi.yml`, deploy the eudi files on staging against the acceptance list, and complete one same-device and one QR-code presentation with the EU app's test build. Move the image digests only together with a new conformance run.

## 5. Zero logging in front of Herodes

Herodes writes nothing about requests (spec 9, S7). The things in front of it must not either:

- **Traefik access logs.** The stack sets, per router (both herodes's and the wallet router):

  ```
  traefik.http.routers.<router>.observability.accesslogs=false
  traefik.http.routers.<router>.observability.tracing=false
  traefik.http.routers.<router>.observability.metrics=false
  ```

  This needs Traefik v3 with per-router observability options. Check once after deploying: make a request and confirm that nothing for this host appears in Traefik's access log. If your Traefik is older, turn the access log off globally or move Herodes to an entrypoint without one.

- **Container logs.** Herodes's own output is static (start-up line, error classes) and kept small with `json-file`, 1 MB, two files. MongoDB, Redis and the sidecars use the `none` log driver. Do not change those back.

- **Anything else in the path**: a CDN, WAF or load balancer in front of Traefik keeps its own logs and breaks the client-address rule above. Do not put one there.

- **Monitoring**: `/healthz` answers `ok` and is the only endpoint meant for probes. For counts, use `herodes stats` (daily aggregates, no identifiers). There is no metrics endpoint.

## 6. Certificate Transparency and the wildcard option

Every publicly trusted TLS certificate is recorded in public Certificate Transparency logs. A certificate for `age.example.org` announces the host name under your domain the moment it is issued. A **wildcard certificate** for `*.example.org` keeps the individual host name out of the logs.

1. Configure a **DNS-01** certificate resolver in the shared Traefik (Let's Encrypt issues wildcards only through DNS challenges), for example `letsencrypt-dns` with your DNS provider's API token.
2. Add `deploy/komodo/compose.wildcard.yaml` as the last file of the stack, and set `APP_CERT_RESOLVER=letsencrypt-dns` and `APP_CERT_DOMAIN=example.org`. The wallet router of the eudi file asks for no certificate of its own, so the wildcard serves it as well.

The DNS record itself is still visible to anyone who asks for it by name.

## 7. Webhooks and return addresses of the commercial providers

Point the providers at these addresses (with `acme` as the tenant):

| Provider | Setting | Address |
|---|---|---|
| Yoti | notification URL | `https://age.example.org/t/acme/drivers/yoti/notify` |
| Didit | webhook destination | `https://age.example.org/t/acme/drivers/didit/webhook` |

The browser comes back to `/t/acme/drivers/<driver>/return`; the drivers set that themselves. Set the shortest data retention the provider's console offers. Before production, check one real webhook of each provider on staging: CI has only mocks (README, "The commercial drivers").

## 8. Updates and releases

Production follows `:latest`, which moves only on a `vX.Y.Z` tag; staging follows `:prerelease`, which moves on every version tag. Deploy the stack in Komodo to pull. A pre-release for staging is a `vX.Y.Z-pre.N` tag on a merge commit.

Before each release, re-check spec section 10 against the current state of the EU KIDS Act (spec 13.6).

## 9. Backups

| What | Where | Why |
|---|---|---|
| Tenant secrets | password manager + offline | Losing one means everyone of that tenant verifies again. |
| Signing keys | password manager + offline | Losing them means apps must fetch new keys; rotate with a `next` key first (spec 4.4). |
| `herodes.yaml` | with the host's configuration backup | Apps, return URIs, profiles. |
| `verifier.jks` and the trusted-list keystores | password manager + offline | The verifier's identity towards wallets. |
| MongoDB `mongo-data` | your usual backup, encrypted | Records (ciphertext), cost counters, statistics. Restoring an old backup brings deleted records back: keep backups short-lived, see [processing.md](processing.md). |
| Redis | nothing | In-memory by design. |

## 10. Operating

- `herodes stats [--tenant t] [--days n]`: daily counts per tenant and app.
- `herodes delete --tenant t --subject s [--app a]`: delete on request (GDPR Art. 17); people can also do it themselves at `/t/<tenant>/delete`.
- `herodes rotate-secret --tenant t`: a new secret; every record becomes unfindable.
- `herodes bench-kdf`: time Argon2id on this host. Run it once on the production host before the first release; the target median is 50 to 100 ms (spec 4.2).

Run commands inside the stack with `docker compose exec herodes herodes <command>`.
