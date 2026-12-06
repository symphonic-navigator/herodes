# Spike 1A: EU verifier sidecar and zero-knowledge proofs

Checked 2026-12-06 · Plan milestone 1, spike 1A · Spec 6.4, 13.1, 13.2; K2

## Result

1. **Sidecar:** run `ghcr.io/eu-digital-identity-wallet/av-srv-verifier-endpoint` (the age verification variant, `v0.0.1`, published June 2026), pinned by digest. Images *are* published, contrary to spec 13.1. The general `eudi-srv-verifier-endpoint` (`v0.12.0`) has the same API and is the fallback. The older AV fork is archived.
2. **ZKP is not available from any official verifier today.** The AV profile allows ZKP **only over the W3C Digital Credentials API**, not over OpenID4VP, and neither official verifier backend mentions ZKP or the DC API. The only verifiers that check Longfellow proofs are two experimental community projects. So `zkpOnly` cannot be met with the official components at v0.1.0.
3. **No TypeScript replacement** for the sidecar: none verifies mdoc presentations, and the only JavaScript Longfellow verifier shells out to the C++ binary and has never seen a proof from a real phone. The sidecar stays.
4. **No relying-party registration** is required by the AV profile; issuers are checked against the AV trusted list, with an acceptance list for development.
5. **CI**: recorded mock in every CI run, the real image only in the manual workflow, as the plan already says.

One decision for Chris follows from point 2 (end of this document).

## 1. Which verifier backend

| Image | Tags (GHCR, 2026-12-06) | Digest of the newest | State |
|---|---|---|---|
| `ghcr.io/eu-digital-identity-wallet/av-srv-verifier-endpoint` | `v0.0.1`, `latest` | `sha256:889652f9aeb4df65b1301ee04f0c6d65a38ec2c93abd03988171acfaea6a67ac` | Age verification variant, OpenID4VP 1.0, has `VERIFIER_MDOC_REDIRECTURICLIENTIDINDEVICEAUTHHANDOVER` for the AV profile's `redirect_uri` client id. README: "not ... production use". |
| `ghcr.io/eu-digital-identity-wallet/eudi-srv-verifier-endpoint` | `v0.7.0` … `v0.12.0`, `latest` = `v0.12.0` | `sha256:b56390f2078f9ce705f2b20db86fdd52297c0a587dd4110c82f173c223a3a07f` | General EUDI verifier (renamed from `eudi-srv-web-verifier-endpoint-23220-4-kt`); Kotlin, Spring Boot, JDK 17; same disclaimer. |
| `ghcr.io/eu-digital-identity-wallet/av-srv-web-verifier-endpoint-23220-4-kt` | `latest` | — | Repository archived on 2026-07-06. Do not use. |

Both live images expose the same API, so the driver does not depend on the choice. Recommendation: the AV variant, because it targets the AV profile the EU app implements; milestone 9's manual conformance run confirms it against the real image and the AV test issuer, and switches to `eudi-srv-verifier-endpoint` if the AV variant falls behind.

The images could not be started from this cloud environment (the GHCR blob host is blocked by its network policy); tags and digests were read from the registry API.

### Configuration (environment)

| Purpose | Variable |
|---|---|
| Public base URL (wallet-facing) | `VERIFIER_PUBLICURL` |
| Client identification | `VERIFIER_CLIENTIDPREFIX` (`pre-registered` default, `x509_san_dns`, `x509_hash`), `VERIFIER_ORIGINALCLIENTID`; AV profile: `redirect_uri` via `VERIFIER_MDOC_REDIRECTURICLIENTIDINDEVICEAUTHHANDOVER` |
| Signing key / access certificate | `VERIFIER_ACCESS_CERTIFICATE_KEYSTORE`, `_KEYSTORE_TYPE`, `_KEYSTORE_PASSWORD`, `_ALIAS`, `_PASSWORD`, `_SIGNING_ALGORITHM` ("cannot be self-signed": development needs a local test CA) |
| Response mode | `VERIFIER_RESPONSE_MODE` / `VERIFIER_DEFAULTHTTPRESPONSEMODE` (`DirectPost`, `DirectPostJwt`) |
| Trust | `VERIFIER_TRUSTSOURCES_0_PATTERN=eu.europa.ec.av.*`, `VERIFIER_TRUSTSOURCES_0_LOTL_LOCATION` (or `..._TL_LOCATION`); or `VERIFIER_TRUSTVALIDATOR_SERVICEURL`. **Default trusts every issuer**: the driver's `configure()` refuses to start unless a trust source is set (fail closed). |
| Retention | `VERIFIER_MAXAGE` (default `PT1H`), `VERIFIER_PRESENTATIONS_CLEANUP_MAXAGE`: set both to the flow lifetime (10 minutes) |
| Logging | No documented switch. Spring Boot's `LOGGING_LEVEL_ROOT=ERROR` applies, plus the stack's log driver `none` (plan Task 11.1). The verifier keeps an event log per transaction (`/ui/presentations/{id}/events`); the API must be reachable only from Herodes on the internal network. |

## 2. Endpoints the driver calls

Herodes → sidecar (internal network only; "Verifier API needs to be protected"):

```http
POST /ui/presentations
Content-Type: application/json

{
  "dcql_query": {
    "credentials": [{
      "id": "av",
      "format": "mso_mdoc",
      "meta": { "doctype_value": "eu.europa.ec.av.1" },
      "claims": [{ "path": ["eu.europa.ec.av.1", "age_over_18"] }]
    }]
  },
  "nonce": "<32 random bytes, base64url>",
  "response_mode": "direct_post",
  "jar_mode": "by_reference",
  "request_uri_method": "get",
  "wallet_response_redirect_uri_template": "https://age.example.org/t/<tenant>/drivers/eudi/return?response_code={RESPONSE_CODE}",
  "profile": "openid4vp"
}
```

```json
{ "transaction_id": "…", "client_id": "x509_san_dns:age.example.org", "request_uri": "https://age.example.org/verifier/wallet/request.jwt/…", "request_uri_method": "get" }
```

The driver builds the same-device link and the QR from `client_id` and `request_uri` (`eudi-openid4vp://?client_id=…&request_uri=…`, or `openid4vp://` for the AV app). Result:

```http
GET /ui/presentations/{transaction_id}?response_code={response_code}
```

`200` with the wallet response (the driver reads `age_over_18` and drops the rest in memory), `400 PresentationNotSubmitted` (pending, poll again), `400 InvalidResponseCode`, `404` unknown. `response_code` is required for same-device (S4); cross-device polls without it.

For the `wallet` method the query asks for `age_over_18` from `eu.europa.ec.eudi.pid.1` instead. The AV attestation holds `age_over_18` and optional `age_over_NN` only ("SHALL NOT include any other attribute").

These shapes come from the READMEs, not from a live run. Task 9.1 writes them as fixtures for the verifier mock; the manual workflow re-records them against the pinned image.

## 3. Zero-knowledge proofs

- The AV profile (Annex A, A.6, A.8) names one scheme, `longfellow-libzk-v1`, and says: "Zero-Knowledge Proofs are not supported over OpenID for Verifiable Presentations in this version of the profile." ZKP goes through the **Digital Credentials API** (`navigator.credentials.get` in the browser), and "An RP SHALL be able to verify these Zero-Knowledge Proofs." Annex B: peer-reviewed in May 2026; ZK generation on Android 10+ and iOS 27+.
- Neither official verifier README mentions ZKP, Longfellow or the DC API. An independent review (Yivi, April 2026) found "no evidence that the reference verifier supports Longfellow" and that the EU app enables ZK only in its demo build.
- Community verifiers: `pipe23-org/zk-age-verifier` (Python, Apache-2.0, image `ghcr.io/pipe23-org/zk-age-verifier`, DC API sessions, "experimental and unstable") and `hamr0/8een` (Node, wraps the C++ verifier binary, "No proof from a real phone has ever reached this verifier").

What it means: with the official components, `eudi:av-app` and `eudi:wallet` are plain mdoc presentations over OpenID4VP with selective disclosure of `age_over_18` only (one bit, but linkable by the issuer's signature), so their `zkp` field is `false` at v0.1.0. A ZKP path is a second presentation route (DC API in the hosted page plus a ZK verifier), not a flag on the sidecar.

## 4. TypeScript instead of the sidecar

No. No maintained TypeScript library verifies ISO mdoc device responses with issuer trust lists, and no WebAssembly build of longfellow-zk was found. Default answer stands: the sidecar stays.

## 5. Registration, certificates, test environment

- AV profile: "RP registration and trusted lists of RPs" are out of scope; reader and client authentication "not required"; RPs are authenticated by TLS and the Web PKI; client identifier scheme `redirect_uri`. So no registration is needed for `av-app`. National wallets (`wallet` method) may require registration certificates under their own rules; the verifier supports `registration_certificate` in the request when that comes.
- Issuer trust: the AV trusted list. Production: `https://eidas.ec.europa.eu/efda/trust-services/browse/av-tl`; acceptance list with test issuers of several Member States and the `ageverification.dev` test issuer (listed under Iceland): `https://acceptance.eidas.ec.europa.eu/efda/trust-services/browse/av-tl`. Develop against the acceptance list.
- Availability: piloted in France, Denmark, Greece, Italy, Spain, Cyprus and Ireland during 2026; not in Austria.

## 6. Sidecar in CI

The image is a JVM service (Spring Boot); expect a few hundred MiB and some seconds to start. A real end-to-end run also needs a wallet or a test wallet, which CI does not have. So: the recorded mock in every CI run (Task 9.1) and `conformance-eudi.yml` as a manual job against the pinned image, exactly as planned. No extra CI job.

## Changes to the spec and plan (in a later PR)

- Spec 13.1 and 6.4: images are published; name the AV variant and the digest; ZKP needs the DC API route.
- Task 9.1: `configure()` refuses an empty trust source; `VERIFIER_MAXAGE` set to the flow lifetime.
- Task 11.1: the stack sets `LOGGING_LEVEL_ROOT=ERROR` for the verifier besides log driver `none`.

## Decision for Chris

**ZKP for the `eu` profile.** Options: (a) ship v0.1.0 with the official verifier, plain mdoc, `zkp: false`, the `eu` example without `zkpOnly` (as spec 6.2 already does while the KIDS Act is a proposal), and add the DC API + ZK route once an official verifier supports it; (b) build the DC API + ZK route now with the experimental community verifier. **Chris chose (a) on 2026-12-06.** Reasons: the KIDS Act is still in committee, the EU app's ZK is not in its production build, and an experimental verifier in the trust path of an age check is the weaker position.

## Sources

[ageverification.dev](https://ageverification.dev/) (2026-12-06) · [AV profile, Annex A](https://ageverification.dev/av-doc-technical-specification/docs/annexes/annex-A/annex-A-av-profile/) · [Annex B, ZKP](https://ageverification.dev/av-doc-technical-specification/docs/annexes/annex-B/annex-B-zkp/) · [AV trusted list](https://ageverification.dev/AV%20Trusted%20List/) (2026-11-30) · [av-srv-verifier-endpoint](https://github.com/eu-digital-identity-wallet/av-srv-verifier-endpoint) (2026-10-19) · [eudi-srv-verifier-endpoint](https://github.com/eu-digital-identity-wallet/eudi-srv-verifier-endpoint) (2026-10-28) · [archived AV fork](https://github.com/eu-digital-identity-wallet/av-srv-web-verifier-endpoint-23220-4-kt) · [EUDI packages](https://github.com/orgs/eu-digital-identity-wallet/packages?ecosystem=all) · [Yivi security analysis](https://docs.yivi.app/blog/eu-age-verification-security-analysis/) (April 2026) · [zk-age-verifier](https://github.com/pipe23-org/zk-age-verifier) · [8een](https://github.com/hamr0/8een) · GHCR registry API for tags and digests (2026-12-06).
