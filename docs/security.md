# Security

What Herodes protects, how, and what it does not. The normative definitions are in [spec.md](spec.md) (sections 3 to 5 and 12) and [spec/dac-v1.md](../spec/dac-v1.md); this page collects them for operators and reviewers. Reviews: [docs/reviews/](reviews/).

## 1. What Herodes promises

1. **Zero knowledge of evidence.** No date of birth, document, face image or raw wallet presentation is stored, logged or passed to the core. Drivers can report only `adult`, `not_adult` or `failed`; the driver API's types allow nothing else.
2. **One bit out.** An app learns `confirmed` or `not_confirmed` for a request or a lookup, and nothing else: every way a flow ends gives an answer of the same shape and length (spec 3.2), the token and lookup endpoints answer after latency floors, and nothing readable is in any browser URL (only `request_uri` and `code` handles).
3. **Zero logging.** Herodes prints only static lines and error classes; no path, query, header, body, client address, identifier, code, provider reference or error message. The stack turns off the proxy's access log, tracing and metrics for the host and the databases' and sidecars' logs. A test runs the whole system with marker values and fails if one reaches stdout, stderr, MongoDB (outside ciphertext) or Redis.
4. **Tenant separation.** A tenant is one legal entity with its own secret, signing keys, apps, drivers, MongoDB collection `records_<tenant>` and Redis prefix. No function takes two tenants, and two tenants may not name the same secret or key variable.
5. **Fail closed.** The server refuses to start on an invalid configuration, a missing secret, a paid driver without a cost cap, a profile that breaks its own switches, or a Didit workflow that is not the ISO/IEC 27566-1 template.

## 2. Formats (version 1)

Every stored format exists once, in `packages/formats`, with a version byte and test vectors written by `scripts/generate-format-vectors.ts` straight from the spec without importing the package. A format changes only with a new version and new vectors. Primitives: `@noble/ciphers` (XChaCha20-Poly1305, pinned to the draft-irtf-cfrg-xchacha-03 known-answer test), `@noble/hashes` (HMAC, HKDF, SHA-256), Argon2id from the runtime's `node:crypto`, cross-checked against `hash-wasm`.

### Identifier input and derivation (spec 4.1, 4.2)

```
input       = "herodes/v1/id" 0x00 tenant 0x00 scope 0x00 subject
salt        = HMAC-SHA-256(tenant_secret, "herodes/v1/argon2-salt")
k           = Argon2id(input, salt, m = 64 MiB, t = 2, p = 1, len = 32)
lookup_id   = HKDF-SHA-256(ikm = k, salt = tenant_secret, info = "herodes/v1/lookup",  32)
content_key = HKDF-SHA-256(ikm = k, salt = tenant_secret, info = "herodes/v1/content", 32)
```

- `scope` is the app id for `account:` subjects and empty otherwise, so account ids never meet across apps.
- Subjects with control characters are refused at the API, so the `0x00` separators are unambiguous.
- Argon2id runs only for an authenticated identifier: after the email code, or for a subject vouched by a verified app signature. A process-wide semaphore (2 running, 16 waiting by default) bounds it; beyond that, "busy".
- Parameters are part of format v1. They were measured at about 80 ms on a laptop and a 1-vCPU container (spike 1C); run `herodes bench-kdf` on the production host once before relying on them (target median 50 to 100 ms).

### Record (spec 4.3)

`{ _id: lookup_id, c: Binary(169), x: Date }` in `records_<tenant>`:

- `c` = `0x01` ‖ nonce (24, random) ‖ XChaCha20-Poly1305(`content_key`, nonce, plaintext, aad `"herodes/v1/record" 0x00 tenant 0x00 lookup_id`).
- Plaintext: canonical JSON right-padded with `0x00` to 128 bytes, so confirmed and blocked records have the same length; only the canonical form opens.
- `x` (TTL index) is on every record and always a UTC midnight.
- A confirmation counts only for a profile that offers the method it came from (spec 3.1 step 5), so `euCertifiedOnly`, `zkpOnly` and `doubleBlindOnly` also limit which past confirmations are accepted.
- A `not_adult` result never replaces a live confirmation.

### Flow state, pushed requests, codes (spec 3.3)

Sealed in Redis (no persistence) under `HMAC(secret)` handles with XChaCha20-Poly1305 and a key derived from a random 256-bit secret that only the browser cookie (`__Host-f`) or the handle holds, padded to a fixed 4096 bytes, aad bound to the tenant. Redis alone shows no subject, `state`, return URI or answer. Replay caches and reference handles use a per-tenant Redis key derived from the tenant secret.

### Answers and app messages (spec 4.4, DAC 4 and 5)

- ES256 JWS only; `jwk`, `jku`, `x5u`, `x5c` and unknown `crit` headers are refused; keys are looked up per app by `kid`.
- App messages live at most 120 seconds, carry a `jti` that is refused on replay, and a return URI that must match a registered one exactly.
- Answers: `exp = iat + 300`, a 22-character `jti`, the request's `jti` in `req`, `state` echoed; `confirmed` and `not_confirmed` answers have the same length.
- `request_uri` (60 s) and codes (60 s) are 32 random bytes, single use, bound to the app and the request; their consumption is atomic.
- Signing keys have states `next`, `active`, `retired`. The JWKS publishes `next` and `active` and keeps a `retired` key for 10 minutes after it stops signing. Publish a `next` key at least a day before making it `active`, so apps' caches have it; Herodes does not enforce that lead time.

### Email codes (spec 5.2)

Six digits from a cryptographic source, 10 minutes, 5 attempts per code, 3 codes per flow, constant-time comparison, and the code limits of spec 5.1 per address and per client address across every flow and the deletion page.

## 3. Abuse and cost

- Rate limits per client address, per app and per email address (spec 5.1), counted in Redis under HMACs with a daily in-memory key.
- A cost cap per paid driver (required) and limits on paid sessions per flow (2), per client address (10 per day) and per identifier (3 per day), so one person cannot use up the cap for everyone (spec 5.4).
- Age estimation asks for threshold 25 by default (`estimationThreshold`), a buffer for the estimate's error; a failed estimate is `failed`, not a block.
- Driver callbacks are authenticated as the provider specifies and only trigger a read with the API key; the browser's return carries no handle of Herodes's and is bound to the flow cookie.
- The `eudi` sidecar runs only with its trust validator, never in always-accept mode, and with only its wallet-facing paths public; Herodes treats any answer from an always-accept sidecar as `failed`.
- Hosted pages: the CSP of spec 7.1 (no inline script or style, nothing from a third party, `frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, `__Host-` cookies with `SameSite=Lax`, POST forms checked with `Sec-Fetch-Site` and `Origin`.

## 4. Residual risks

These are known and accepted, or depend on the operator. Spec 12 is the normative list.

| Risk | What it means | Mitigation |
|---|---|---|
| Relay | An adult can complete the check for someone else. Inherent to remote age checks. | `reverifyDays` where accounts are shared; nothing technical prevents it. |
| Running process | During a flow the identifier is in memory. Herodes protects against database, backup and Redis theft, not against someone who controls the running machine. | Harden and patch the host. |
| Database and secret together | With both, address lists can be tried, slowly (Argon2id, 64 MiB). | Keep the secret only in the environment, the password manager and offline. |
| Block count in a dump | A block expires within days, a confirmation in months, so a dump shows how many blocks are recent (an aggregate, no person). | None needed. |
| Lookup oracle | An app learns whether a subject it names is confirmed. | That is the contract; rate-limited and counted. |
| "Recently failed" for vouching apps | An app that vouches for a subject and drives the hosted pages itself can see whether that subject is under a block (a recent `not_adult`): 24 hours for free methods, `paidBlockDays` for paid ones. The lookup endpoint hides this; the flow pages cannot fully. | Open for Chris's decision (drop the free-method block, or document it); keep `paidBlockDays` off. |
| Deleting one's own block | Whoever reads mail at the address can delete the record, a block included, and try again at once. Another address is a bypass anyway. | Open together with the item above. |
| Code guessing | Six digits and the code limits allow about 15 guesses per hour per address; restarts and the daily key rotation empty the counters. The attacker must start a flow without `subject` or `confirm_email`, and the person receives every code mail. | Accepted for v0.1.0; a daily ceiling of failed codes per address is a candidate for a later release. |
| Derivation capacity | One semaphore serves all tenants; an app at its lookup limit takes a large share, and flows can see "busy". | Lower `lookupPerMinute` and `derivation` settings to the host; one installation per heavy tenant. |
| Restarts | Rate-limit counters and open driver attempts live in memory; a restart empties them, and Didit sessions of attempts lost in a restart are not erased by Herodes. | One instance; set Didit's shortest retention in its console. |
| Shared NAT | 10 starts per 10 minutes per IPv4 address can lock out a campus or carrier-grade NAT. | Raise `startPer10Minutes` for such audiences. |
| No zero-knowledge proofs in v0.1.0 | The `eudi` methods present a plain mdoc with `age_over_18`; the issuer's identity (often a Member State) is visible to the verifier. | The ZK route follows once an official verifier supports it (spec 14). |

## 5. Reporting a vulnerability

Report privately through GitHub's security advisories for this repository, not in a public issue.
