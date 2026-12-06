# Delegated Age Check (DAC) — version 1

Status: draft for approval, 2026-12-06 · License: MIT (see `spec/LICENSE`) · Implementations: Herodes (reference service), `@herodes/dac-client` (reference client)

DAC is the contract between an **app** that needs to know whether a person is an adult and an **age check service** that finds out for it. The app delegates the whole age check: it never talks to a proof source and learns exactly one bit, `confirmed` or `not_confirmed`.

This document is normative. "MUST", "MUST NOT", "SHOULD" and "MAY" are used as in RFC 2119 and RFC 8174. JSON Schemas and test vectors for every message live next to this document (`spec/v1/schemas/`, `spec/v1/vectors/`) and are generated before any implementation code; where prose and schema disagree, that is a bug in this document, to be fixed with a new revision.

## 1. Design rules

1. **One bit out.** The answer carries `confirmed` or `not_confirmed` and nothing that says why: no method, no threshold, no reason, no timing that depends on the reason.
2. **Nothing readable in the browser.** Identifiers and answers never travel in a URL. The browser carries only short-lived, single-use, opaque handles; everything with meaning goes server to server.
3. **Every message signed.** Requests are JWS signed by the app's key; answers are JWS signed by the service's key. Keys are registered, never taken from a message.
4. **Standard pieces only.** JWS (RFC 7515) compact serialisation, JWK/JWKS (RFC 7517), ES256 (RFC 7518 §3.4), the pushed-request pattern of OAuth PAR (RFC 9126) and the code-exchange pattern of the OAuth authorization code flow. No new cryptography.

## 2. Roles and identifiers

| Term | Meaning |
|---|---|
| **service** | The age check service (Herodes). One installation can host several **tenants**; each tenant is a separate issuer with its own keys and is, for DAC, a separate service. |
| **issuer** | The tenant's identifier, an HTTPS URL: `https://age.example.org/t/<tenant>`. |
| **app** | A relying party, registered with exactly one tenant. Identified by `app_id`, a string the operator assigns (`[a-z0-9-]{1,64}`). |
| **subject** | A typed identifier for the person (section 3). |
| **threshold** | 18 in v1. A service MUST NOT answer `confirmed` for any other threshold in v1. |

All times are NumericDate (seconds since the epoch, UTC). Clock skew tolerance is 30 seconds in both directions.

## 3. Subjects

A subject is `<type>:<value>`, UTF-8, at most 320 bytes.

| Type | Form | Meaning | Reuse |
|---|---|---|---|
| `email` | `email:<address>` | An address the app (or the service) has confirmed. | Across all apps of the tenant. |
| provider | `<provider>:<subject>`, e.g. `github:583231`, `discord:80351110224678912` | The stable subject a sign-in provider issued. `<provider>` is `[a-z0-9-]{1,32}` and not `email` or `account`. | Across the tenant's apps that present the same provider subject. |
| `account` | `account:<opaque id>` | The app's own account id. | Only in the app that sent it. |

**Normalisation** (both sides MUST apply it before signing or deriving): trim leading and trailing whitespace, lower-case the type, and for `email` lower-case the whole address. Nothing else: no removal of dots or `+tags`, no provider-specific rules. Provider subjects and account ids are otherwise taken byte for byte.

A subject sent by an app is **vouched**: the service trusts it because the request is signed with the app's server-side key. An app MUST NOT vouch for an email address it has not confirmed, and MUST NOT create signed requests in a browser.

## 4. Keys

### 4.1 App keys

Each app has one or more ES256 key pairs. The private key stays on the app's server. The public key (a JWK with `kid`) is registered with the service by the operator, out of band. A service MUST verify every app-signed message against the keys registered for the `iss` it names, and MUST reject a message whose `kid` is not registered for that app. Keys are never accepted from a message header (`jwk`, `jku`, `x5u`, `x5c` MUST be rejected).

### 4.2 Service keys

Each tenant has its own ES256 signing keys, published at:

```
GET https://age.example.org/.well-known/dac/t/<tenant>/jwks.json
```

The tenant's metadata, following the RFC 8414 insertion rule:

```
GET https://age.example.org/.well-known/dac/t/<tenant>
```

```json
{
  "issuer": "https://age.example.org/t/acme",
  "dac_versions": ["1"],
  "jwks_uri": "https://age.example.org/.well-known/dac/t/acme/jwks.json",
  "pushed_request_endpoint": "https://age.example.org/t/acme/dac/v1/par",
  "start_endpoint": "https://age.example.org/t/acme/dac/v1/start",
  "token_endpoint": "https://age.example.org/t/acme/dac/v1/token",
  "lookup_endpoint": "https://age.example.org/t/acme/dac/v1/lookup",
  "delete_endpoint": "https://age.example.org/t/acme/dac/v1/delete"
}
```

Rotation: the JWKS publishes a new key at least 24 hours before it signs anything, and keeps a retired key until the last answer it signed has expired. Clients SHOULD cache the JWKS for at most one hour and refetch once on an unknown `kid`.

## 5. Messages

All app-signed messages are compact JWS with header `{"alg":"ES256","typ":"<type>","kid":"<app key id>"}`. All service-signed answers use `{"alg":"ES256","typ":"dac-answer+jwt","kid":"<service key id>"}`. A receiver MUST check `alg` is exactly `ES256` and `typ` is exactly the expected value, and MUST reject unknown critical headers.

Common claims of every app-signed message:

| Claim | Rule |
|---|---|
| `iss` | The `app_id`. |
| `aud` | The tenant's `issuer`, exactly. |
| `iat` | Not in the future. |
| `exp` | At most **120 seconds** after `iat`. |
| `jti` | 16 to 64 characters of base64url, unique per app. The service rejects a `jti` it has seen for this app until the message's `exp` has passed. |

### 5.1 Pushed request — start of a flow

```
POST /t/<tenant>/dac/v1/par
Content-Type: application/x-www-form-urlencoded

request=<JWS, typ "dac-request+jwt">
```

Claims in addition to the common ones:

| Claim | Required | Rule |
|---|---|---|
| `return_uri` | yes | MUST exactly match (string comparison) one of the return URIs registered for the app. A request cannot register a new one. |
| `state` | yes | 16 to 256 printable ASCII characters, chosen by the app, returned in the answer. |
| `subject` | no | A vouched subject (section 3). When present, the service asks the person for no identifier. |
| `confirm_email` | no | An address the app knows but has not confirmed. The service confirms it by code; the person cannot change it. MUST NOT be present together with `subject`. |
| `profile` | no | The name of one of the app's profiles. Default: the app's default profile. |
| `blocking_variant` | no | `"malicious_compliance"` or `"restricted"`: overrides the app's configured blocking page for this flow. |

Neither `subject` nor `confirm_email`: the service asks the person for an address and confirms it. The resulting confirmation is stored under that address, which the app does not learn; the app can therefore not look it up later. Apps that want lookups send `subject` or `confirm_email`.

Response `201`:

```json
{ "request_uri": "urn:dac:request:4oD8bM2c1Ue0WkZtYp7xGQ", "expires_in": 60 }
```

`request_uri` is single use and lives at most 60 seconds. Errors: `400` with `{"error":"invalid_request"}` for every malformed, unsigned, mis-signed, expired, replayed or not-allowed request, without further detail; `429` with `{"error":"slow_down"}` when the app exceeds its rate limit.

### 5.2 Browser start

The app redirects the browser (303) to:

```
GET /t/<tenant>/dac/v1/start?request_uri=urn%3Adac%3Arequest%3A4oD8bM2c1Ue0WkZtYp7xGQ
```

An unknown, expired or used `request_uri` shows a static error page and never redirects anywhere: without a valid request the service does not know a return address it may use.

### 5.3 Return to the app

Every way the flow ends (section 6) returns the browser with a **303** to:

```
<return_uri>?code=<code>
```

`code` is 32 bytes of randomness in base64url (43 characters), single use, valid **60 seconds**, bound to the app and to the request. The return carries nothing else. The app MUST NOT treat the arrival of a code as a result.

### 5.4 Code redemption

```
POST /t/<tenant>/dac/v1/token
Content-Type: application/x-www-form-urlencoded

assertion=<JWS, typ "dac-redeem+jwt">
```

Additional claim: `code`. The service checks that the code was issued to this `iss` and was not redeemed before, then answers `200` with `Content-Type: application/jwt` and the answer (5.6) as body. A second redemption of the same code fails and SHOULD revoke nothing else. Errors as in 5.1.

### 5.5 Lookup — server to server, any time

```
POST /t/<tenant>/dac/v1/lookup
Content-Type: application/x-www-form-urlencoded

request=<JWS, typ "dac-lookup+jwt">
```

Additional claim: `subject` (required). Answer `200`, `application/jwt`, the answer (5.6) with `req` set to the lookup's `jti` and without `state`. The lookup never changes stored state except an inactivity refresh (service-defined), and it takes the same time whatever the outcome (section 7).

An `account:` subject is answered only for the app that created it: the same account id sent by another app is a different subject and is `not_confirmed` unless confirmed there.

### 5.6 The answer

```json
{
  "iss": "https://age.example.org/t/acme",
  "aud": "shop",
  "iat": 1796558400,
  "exp": 1796558700,
  "jti": "kT0w6m3nN0ZgQd5l7d2C7w",
  "req": "Zk2hN1Q0b3p1m8xYq4cT1g",
  "state": "c5d1f2e7a9b4c3d2e1f0a9b8",
  "result": "confirmed"
}
```

| Claim | Rule |
|---|---|
| `iss`, `aud` | The tenant's issuer; the `app_id`. |
| `iat`, `exp` | `exp` = `iat` + **300 seconds**. |
| `jti` | Unique. The app MUST reject an answer whose `jti` it has seen. |
| `req` | The `jti` of the pushed request (flows) or of the lookup it answers. The app MUST compare it with the `jti` it sent. |
| `state` | Flows only: the request's `state`. The app MUST compare it with the value it stored for the browser session. |
| `result` | `"confirmed"` or `"not_confirmed"`. |

No other claims. A receiver MUST reject an answer that carries any claim not in this table: an implementation that adds "helpful" claims breaks the contract.

### 5.7 Deletion

```
POST /t/<tenant>/dac/v1/delete
Content-Type: application/x-www-form-urlencoded

request=<JWS, typ "dac-delete+jwt">
```

Additional claim: `subject`. The service deletes what it stores under that subject for this tenant (for `account:` subjects, for this app) and answers `204` whether or not anything existed. A service MUST also offer people a way to delete records for addresses they can confirm themselves; that path is not part of the app contract.

## 6. Uniform outcome

Every end of a flow after a valid `request_uri` was accepted ends in the same way: a 303 to `return_uri?code=...`, a redeemable code, and an answer of the same shape. This covers: confirmed; not old enough; the person aborts; the person uses a "back" link; a technical failure; a proof source outage; no method available; a still-running block; the flow timing out (the service then shows a page with a link back, and the code is issued when the person follows it).

The answer is `confirmed` only when the person is confirmed. Every other end yields `not_confirmed`. A conforming service MUST NOT let the app tell these ends apart by anything it can observe: the answer, the code's form, response sizes, headers, cookies or the time the token endpoint takes. The moment the browser returns is the person's: for every `not_confirmed` end the service shows a page and returns when the person follows its link, so return timing reflects the person, not the reason.

## 7. Timing

The token, lookup and delete endpoints MUST answer no earlier than a fixed floor after the request arrived (with random jitter) that lies above their slowest successful path, so that `confirmed`, `not_confirmed`, unknown subject and blocked subject take the same time. The floor is service configuration; Herodes defaults to 250 ms + up to 50 ms jitter for lookups.

## 8. Rate limits

Services MUST rate-limit every endpoint per app and per client address, and answer `429 {"error":"slow_down"}` (server-to-server) or a static page (browser). Limits are service configuration.

## 9. What an app must do (summary)

1. Sign every request on the server; never in a browser.
2. Store `state` and the request `jti` with the browser session before redirecting.
3. On return, redeem the code server to server within 60 seconds.
4. Verify the answer: signature against the tenant's JWKS, `alg`, `typ`, `iss`, `aud`, `exp`, `jti` not seen, `req` and `state` equal to the stored values, no unknown claims.
5. Act only on `result`.

## 10. Conformance

`packages/dac-conformance` (MIT) runs against any service or client and checks at least: schema validity of every message; rejection of unsigned, wrongly signed, expired, replayed and over-long-lived requests; exact `return_uri` matching; single use of `request_uri` and `code`; answer claims exactly as in 5.6; section 6 with a mock proof source for every listed end, comparing answers, response sizes and headers, and token-endpoint timing within a tolerance; section 7 for lookups.

## 11. Versioning

The path carries the version (`/dac/v1/`), the metadata lists supported versions. Any change that a v1 client or service could misread is a new version. Adding an optional request claim that a v1 service may ignore is a revision of this document, not a new version; adding any answer claim is a new version.

## 12. Security considerations

- **Relay.** Remote age checks cannot stop an adult from completing the check for someone else (a QR code scanned on another person's phone). DAC does not try to.
- **Lookup as oracle.** An app can ask about any subject it can name. That is the feature; services rate-limit it and count lookups per app.
- **What the service learns.** The service learns which subject was checked for which app. It learns nothing else about the app's user, and a proof source learns only that the service asked.
- **Code interception.** A code is useless without the app's private key, single use and short-lived.
