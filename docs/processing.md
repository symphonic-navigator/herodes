# Description of processing (for operators)

This document describes what a Herodes installation processes, so an operator can fill in their record of processing activities (GDPR Art. 30), write the privacy notice (Art. 13) and carry out the DPIA ([dpia-template.md](dpia-template.md)). It describes Herodes as built in version 0.1.0; it is not legal advice, and the operator remains responsible for their own assessment. Section numbers refer to [spec.md](spec.md).

## 1. Purpose and roles

**Purpose.** Establish, for the operator's own services ("apps"), whether the person behind an identifier is at least 18, so the operator can keep minors out of adult-only services as EU and national law on protecting minors online requires (the DSA Art. 28 and the Commission's guidelines; national rules; the proposed EU KIDS Act). Herodes answers one bit per check: `confirmed` or `not_confirmed`.

**Roles.**

| Party | Role | What it gets |
|---|---|---|
| The operator (a tenant) | Controller | Everything below, inside its own installation. One installation can hold several tenants; each is a separate legal entity with separate keys and collections (spec 2.3). |
| The operator's apps | Part of the controller (same legal entity as the tenant) | The one-bit answer, signed, for a subject the app named or the person confirmed. |
| Hosting provider of the server | Processor of the operator | Everything on the machine; see residual risks in [security.md](security.md). |
| SMTP provider of the tenant | Processor | The email address and the code mail for each code sent. |
| Yoti, Didit (only if configured) | Processor of the operator, or independent controller as their own terms say; check and sign their DPA | What their hosted flow collects from the person (document, selfie, app data) under their own notice. Herodes receives only the result and their session id. |
| The EU age verification app or EUDI wallet, and its attestation provider | The person's own tool; the attestation provider is an independent controller for issuing | Nothing from Herodes about the person; the wallet learns the host name of the verifier (the operator's neutral host). |
| The verifier sidecar and trust validator | Part of the operator's installation | The presentation of `age_over_18` and the issuer's certificate chain, for at most 30 minutes, in memory. |

## 2. Categories of data subjects

People who want to use one of the operator's adult-only apps, including minors who try to.

## 3. Data processed

| Data | Where | How long | Form |
|---|---|---|---|
| Identifier: email address, the app's account id, or a provider subject (spec 4.1) | Redis, inside the sealed flow state | The flow: at most 30 minutes (plus 30 minutes for the end page) | Encrypted under a key derived from the browser's flow cookie; Redis has no persistence |
| Email address and code | SMTP provider; Redis (code, sealed) | Code: 10 minutes; mail: the SMTP provider's retention | The mail contains only the code and the copy of `docs/copy.md` |
| Record per identifier: `confirmed` (threshold 18, time, method, assurance, profile) or `blocked` (until when) | MongoDB `records_<tenant>` | Confirmed: until `reverifyDays` after the check or `inactivityDays` after last use (default 730 days); blocked: 24 hours, or `paidBlockDays` for paid methods | Key: a 32-byte value derived with Argon2id from the identifier and the tenant secret; content encrypted, padded to a fixed length (spec 4.2, 4.3). Without the secret, no record can be tied to a person |
| Result of the proof source: `adult`, `not_adult` or `failed` | Memory, Redis (sealed, under a keyed hash of the provider's session id) | Until the flow ends | No evidence: no date of birth, document, image, name or raw wallet presentation reaches the core (hard rule 1) |
| Provider session id (Yoti, Didit), verifier transaction id | Process memory; Redis as keyed hash | Until the attempt ends, at most 30 minutes | Didit sessions are deleted at Didit once the attempt ends |
| Client IP address | Process memory; Redis only as HMAC under a daily key held in memory | The rate-limit window (at most one hour) | Never logged, never stored in clear; IPv6 reduced to the /64 |
| Cookies `__Host-f` (flow), `__Host-d` (deletion) | The person's browser | Session cookies; the server side lives at most 30 minutes | Random 256-bit values; strictly necessary for the requested check (ePrivacy Art. 5(3) exemption) |
| Daily counts per tenant and app (flows started, confirmed, not confirmed, lookups, no method, cap reached) | MongoDB `stats` | 400 days | Aggregates, no identifiers |
| Paid sessions per day and month | MongoDB `costs` | Rolling | Counters, no identifiers |
| Logs | Container output | Two files of 1 MB | Static lines only (start-up, error classes); never request data (hard rule 2) |

Not processed by Herodes at all: date of birth, age, name, document data, face images, wallet contents beyond `age_over_18`, the app's account data, the person's browsing.

## 4. Legal basis (to be decided by the operator)

Typically Art. 6(1)(c) GDPR (legal obligation) where a law obliges the operator to verify age (national rules on pornography or gambling; the KIDS Act once applicable), otherwise Art. 6(1)(f) (legitimate interest in keeping minors out of an adult-only service, which the DSA Art. 28 and the Commission's guidelines support). Storing the confirmation so that the person does not verify again rests on the same basis; apps that must not remember (AGCOM 96/25 in Italy) set `rememberConfirmations: false`. The operator records the choice in the DPIA.

## 5. Recipients

The operator's own apps (one bit); the processors in section 1. No transfer outside the EU/EEA by Herodes itself; check where the SMTP provider, the hosting provider and Yoti or Didit process data, and their transfer mechanisms.

## 6. Automated decisions (Art. 22)

`not_confirmed` keeps a person out of an adult-only service. Whether that is a decision "with legal or similarly significant effect" is for the operator to assess; Herodes provides the safeguards in any case:

- the "not confirmed" page says why and names the complaint contact (`complaintContact`, required, spec 7.3);
- only `not_adult` from a proof source blocks, never a technical failure or an age estimate below the threshold (spec 3.1 step 9, 6.5);
- a block on free methods lasts 24 hours; the person can try another method (and paid methods unless `paidBlockDays` is set);
- the person can delete their record at `/t/<tenant>/delete` at any time.

The operator must handle complaints through that contact, by a human, and must be able to say which method produced the result (the record stores it, readable with the person's identifier).

## 7. Rights of the data subject

| Right | How |
|---|---|
| Information (Art. 13) | The operator's privacy notice, linked from the app. Herodes's hosted pages name the operator (`operator`) and the complaint contact. |
| Access (Art. 15) | The operator can find a record only with the identifier: ask for it, then use the deletion page's lookup or `herodes delete` (which says nothing either way). A dedicated read command is not part of 0.1.0; the record holds only what section 3 lists. |
| Erasure (Art. 17) | Self-service at `/t/<tenant>/delete` (address and code), the app through DAC `delete`, the operator with `herodes delete`. Backups: see section 8. |
| Rectification (Art. 16) | A wrong result is corrected by deleting the record and verifying again. |
| Objection (Art. 21) | Where the basis is Art. 6(1)(f): the person can delete the record and not use the service. |

## 8. Retention and backups

Records expire by MongoDB's TTL index at the day bucket in `x` (spec 4.3). Backups of the MongoDB volume keep deleted and expired records until the backup expires: keep backup retention short (for example 14 to 30 days) and say so in the privacy notice. Redis is never backed up.

## 9. Technical and organisational measures (Art. 32)

See [security.md](security.md). In short: identifiers keyed with Argon2id under a tenant secret held only in the environment; records and flow state encrypted with XChaCha20-Poly1305 and padded to fixed lengths; one bit out per check, equal-length answers and latency floors; nothing readable in browser URLs; strict CSP, no third-party resources on the hosted pages; zero request logging in Herodes, the proxy and the sidecars; tenant separation by key and collection; rate limits and a cost cap; fail-closed start-up checks; signed container images.
