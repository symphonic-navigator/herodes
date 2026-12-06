# Data protection impact assessment (template for operators)

A template for the DPIA (GDPR Art. 35) of an operator who runs Herodes in front of their own services. It is likely required: the people checked include minors, a check can keep someone out of a service, and face age estimation may be in use (EDPB criteria; also check your supervisory authority's list, for Austria the DSFA-V). Fill in every `[…]`. Facts about Herodes come from [processing.md](processing.md) and [security.md](security.md); keep this document in step with the version you run. Not legal advice.

**Controller:** […tenant, legal entity, contact…] · **DPO:** […or "none"…] · **Version of Herodes:** […] · **Date:** […] · **Next review:** […]

## 1. Systematic description

### 1.1 Purposes

- Age assurance before access to […services / apps…], which are offered to adults only because […regulation, or the decision to serve adults only…].
- Remembering the result, so people need not repeat the check (`inactivityDays` […730…], `reverifyDays` […null…]).
- Protection against abuse and runaway costs (rate limits, cost caps).
- Aggregate daily statistics without identifiers (400 days).

### 1.2 Data flow

```
person's browser ──► app ──(signed request, server to server)──► Herodes
                         ◄──────── one-time code in the return URL ────────┘
Herodes ──► email code via […SMTP provider…]
Herodes ──► proof source: EU age verification app / EUDI wallet (verifier sidecar, on this server)
                       or […Yoti / Didit…] (hosted flow at the provider)
proof source ──► Herodes: adult / not adult / failed (no evidence)
app ──(redeems the code, server to server)──► Herodes ──► app: confirmed / not confirmed
```

### 1.3 Data, places and retention

Copy the table of [processing.md](processing.md) section 3 and adjust the values you configured (`inactivityDays`, `reverifyDays`, `paidBlockDays`, backup retention, SMTP and provider retention).

### 1.4 Processors and other recipients

| Recipient | Role | Agreement | Location and transfer mechanism |
|---|---|---|---|
| […hosting provider…] | Processor | […DPA date…] | […] |
| […SMTP provider…] | Processor; learns address, code and product name | […] | […] |
| […Yoti…] | […processor / controller per its terms…] | […] | […UK: adequacy decision…] |
| […Didit…] | […] | […] | […check its sub-processors…] |
| The person's EU age verification app or wallet | The person's own tool; the attestation provider is a separate controller | none | on the device |

## 2. Necessity and proportionality

- **Why age assurance at all:** […the rule that applies, or the decision to offer the service to adults only, and why…].
- **Why these methods:** […list the profiles and methods; why EU-certified methods first; why a commercial fallback until national solutions exist; why (or why not) age estimation, with its buffer threshold…]. Self-declaration was rejected as insufficient (KIDS Act proposal, recital 50; Commission guidelines).
- **Why Herodes and not a provider in the app directly:** the app learns one bit and never sees a provider's data; the provider never learns which app asked (for the EU app); evidence is never stored.
- **Why remember results:** to avoid repeated checks; stored only as an encrypted record under a key derived from the identifier and a secret.
- **Why blocks:** […none (the default: free methods are never blocked), or `paidBlockDays` for paid methods and why…].
- **Minimisation:** only `age_over_18` is requested from wallets; only a threshold answer from providers; no date of birth, document or image reaches Herodes.
- **Information and rights:** privacy notice at […privacyUrl…], linked from every hosted page; deletion at `/t/<tenant>/delete`; complaints at […complaintContact…].

## 3. Risks to the rights and freedoms of people

Rate each: likelihood (remote, possible, likely) × severity (minimal, significant, serious, maximum).

| # | Risk | Likelihood | Severity |
|---|---|---|---|
| R1 | Wrongful exclusion of an adult: no suitable method (no smartphone, no document, EU app not available in the country), estimation error, cost cap reached, shared-NAT rate limits | […] | […] |
| R2 | Discrimination: estimation bias by skin tone, age or gender; disability; people without documents | […] | […] |
| R3 | Disclosure that a person is a minor: a vouching app reading the block page (see security.md section 4), a dump's count of recent blocks | […] | […] |
| R4 | Linking a person across services or tenants | […] | […] |
| R5 | Breach of the database together with the tenant secret: addresses can be tried against records, slowly | […] | […] |
| R6 | Processing of face images and documents at the providers, their retention and sub-processors | […] | […] |
| R7 | Transfers outside the EU/EEA | […] | […] |
| R8 | Circumvention (relay by an adult, borrowed documents): risk to minors | […] | […] |
| R9 | Function creep of lookups by apps | […] | […] |
| R10 | Unavailability of the check (provider or host outage) | […] | […] |

## 4. Measures

| Risk | Measures in Herodes | Measures of the operator |
|---|---|---|
| R1, R2 | More than one method per profile; fallback list; "no method" page with the complaint contact; a failed estimate never blocks; paid limits per person instead of a lock-out for everyone | […methods offered, complaint handling by a human, monitoring `no_method` and `cap_reached` in `herodes stats`…] |
| R3 | One bit per answer, equal-length answers, latency floors, padded records | […`paidBlockDays` off; block decision…] |
| R4 | Per-tenant secret and keys; `account:` subjects scoped to their app | […] |
| R5 | Argon2id (64 MiB) with a server secret; encryption of every record; secret only in the environment | […secret storage, access control, patching, backups encrypted and short-lived…] |
| R6, R7 | Threshold-only requests; Didit sessions deleted after use; no identifier sent to providers | […DPAs, shortest retention in the providers' consoles, transfer assessment…] |
| R8 | Methods with assurance `verified` first; estimation with a buffer | […`reverifyDays` where accounts are shared…] |
| R9 | Lookups rate-limited and counted | […policy for apps…] |
| R10 | Fail-closed start; free EU methods do not depend on a commercial provider | […monitoring of `/healthz`…] |
| All | Zero logging in Herodes, the proxy and the sidecars; strict CSP; signed images | […] |

## 5. Residual risk and sign-off

Residual risk after the measures: […low / medium / high, per risk…]. If a high residual risk remains, consult the supervisory authority before processing (Art. 36).

Approved by: […name, role, date…] · DPO opinion: […]

## 6. Review triggers

Review this assessment when: a driver or method is added, `estimated` methods are added or their threshold changes, the EU KIDS Act applies (switch to `zkpOnly`), a zero-knowledge route is added, a provider or processor changes, a new country or kind of service is served, or Herodes is upgraded to a version whose changelog touches data, retention or the answer.
