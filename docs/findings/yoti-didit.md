# Spike 1B: Yoti and Didit

Checked 2026-12-06 from the providers' public developer documentation (URLs below; dates are when the pages were read or last changed). No sandbox account was available to this spike, so nothing was called live and no recorded fixtures exist yet. Spec 6.5, 13.3; brief 6 and 7.

## Result

Both providers fit the driver contract of spec 6.3 without returning evidence to Herodes:

- **Yoti**: a session of type `OVER` with threshold 18 returns `status` and `age` = the threshold, nothing else about the person. The webhook is signed in the body (RSA-PSS with Yoti's published key). Good fit.
- **Didit**: only the **ISO/IEC 27566-1 workflow templates** give a bare yes/no ("the response attributes are locked, so the decision carries no personal data"). Every other Didit workflow returns an estimated age, document data or media links. The driver must refuse to start unless the configured workflow is one of those templates. Webhooks are HMAC-SHA256 with a timestamp. Good fit with that restriction.

Neither provider is ZKP or EU-certified (spec 6.1: `zkp: false`, `euCertified: false`), as the spec already assumes. Nothing here has to go to Chris under brief 7: no provider insists on returning evidence.

## Yoti (Age Verification Service)

| Item | Finding |
|---|---|
| Session | `POST https://age.yoti.com/api/v1/sessions`, headers `Authorization: Bearer <API key>`, `Yoti-Sdk-Id: <sdk id>`. Body: `type: "OVER"`, one object per method with `allowed` and `threshold: 18`, `ttl` (60 s to 30 days), `reference_id`, `callback: { url, auto: true }`, `cancel_url`, `notification_url` (https), `retry_enabled`, per-method `retry_limit` (1 to 10), `block_biometric_consent`, `double_blind`. Response `{ id, expires_at }`. |
| Redirect | `https://age.yoti.com?sessionId=<id>&sdkId=<sdk id>`; after the check the person is sent to `callback.url` with the session id appended. |
| Result | `GET https://age.yoti.com/api/v1/sessions/<id>/result` with the same headers. Fields: `status` (`PENDING`, `IN_PROGRESS`, `FAIL`, `COMPLETE`, `ERROR`, `CANCELLED`, `EXPIRED`), `age` ("the threshold value" for `OVER`), `method`, `reference_id`, `evidence_id`, per-method `attempts`. No date of birth, document or image field is documented. |
| Webhook | `notification_url` receives one POST per attempt, retried until 200. **Authentication: an in-body `signature`**: remove `signature` and `sequence_number`, serialise the JSON without spaces, verify RSA-PSS SHA-256 (salt length = signature length − 34) against Yoti's AVS public key published on the notifications page. No header scheme, no shared secret. |
| Methods | Age estimation (selfie, passive liveness), Digital ID (Yoti app, "PASS scheme accredited"), document scan, credit card, mobile, email, national eIDs (BankID, FTN, MitID), and others. |
| Sandbox | Exists; mocked outcomes only; keys come from a Yoti Hub organisation (review "2-3 business hours"). |
| Billing | Not documented publicly; to be asked from Yoti. |

Methods for Herodes (spec 6.1 names kept):

| Method | Yoti method | `assurance` | Note |
|---|---|---|---|
| `yoti:digital-id` | `digital_id` with `age_estimation_allowed: false` | `verified` | Over-18 attribute from the Yoti app, backed by a document |
| `yoti:age-estimation` | `age_estimation` | `estimated` | Needs biometric consent on Yoti's side |
| `yoti:id-document` (new) | `doc_scan` | `verified` | Asynchronous; result may take seconds |

**Driver rules.** Send `type: "OVER"` and threshold 18 only (never `AGE`, which returns the real age). Treat the webhook as a trigger only: verify its signature, then fetch the result by session id with the API key, and report `adult` for `COMPLETE`, `not_adult` for `FAIL`, `failed` for `ERROR`, `CANCELLED`, `EXPIRED`. Drop `evidence_id` in memory. This also covers the browser-return-first race (Review Focus 1): the return triggers the same fetch.

## Didit

| Item | Finding |
|---|---|
| Session | `POST https://verification.didit.me/v3/session/`, header `x-api-key`. Body: `workflow_id` (required), `callback`, `vendor_data`, `metadata`, `session_expiration_time` (3600 s to 28 days). Response 201: `session_id`, `session_token`, `url`, `status`, `expires_at`. Auth errors are 403. |
| Redirect | The person opens `url`; Didit sends them to `callback` with `?verificationSessionId=<id>&status=<status>`. The return is a redirect only; act on the webhook or the decision fetch. |
| Result | `GET https://verification.didit.me/v3/session/<id>/decision/`. For ordinary workflows it holds per-feature arrays (`id_verifications`, `liveness_checks` with an estimated age, media as presigned links). For the **ISO/IEC 27566-1 templates** ("Age Estimation (ISO/IEC 27566-1)", "Age Verification (ISO/IEC 27566-1)") the output is locked to the age decision: "You receive the age decision and nothing else." Threshold set at creation, minimum 13. |
| Webhook | Headers `X-Signature-V2` (HMAC-SHA256 over sorted compact JSON), `X-Signature` (HMAC over the raw body, legacy), `X-Timestamp`; reject if more than 300 s off. Secret per webhook destination. `-Previous` headers for 24 h after rotation. Statuses `Approved`, `Declined`, `In Review`, `Abandoned`, `Expired`, and others. |
| Retention | Retention window set in the console; sessions can be deleted (endpoint not found in the pages read). Standalone age estimation has `save_api_request`, default `true`, which stores the face crop. |
| Sandbox | Separate application and key, never billed, 500 session creations per day, scenarios by `sandbox_scenario`. |
| Billing | Charged when a feature finishes with a final result (`Approved`, `Declined`, `In Review`). Age estimation $0.10, ID verification $0.15 in a workflow. The pricing page announces changes from 2026-11-01 that were not readable; check `didit.me/pricing` before setting the default cost per check. |
| Certifications | ISO 27001, SOC 2, iBeta level 1 and 2 liveness; FSM "Jugendschutz geprüft" for Germany (2026-06-29). "Following a standard is not a certification" (Didit on ISO/IEC 27566-1). |

Methods for Herodes:

| Method | Didit workflow | `assurance` |
|---|---|---|
| `didit:id-document` | "Age Verification (ISO/IEC 27566-1)" | `verified` |
| `didit:age-estimation` (new) | "Age Estimation (ISO/IEC 27566-1)" | `estimated` |

**Driver rules.** `configure()` fetches the workflow and refuses to start unless it is an ISO/IEC 27566-1 template with threshold 18 (fail closed, spec 6.3). Verify `X-Signature-V2` and `X-Timestamp`, then fetch the decision with the API key. `Approved` → `adult`; `Declined` → `not_adult`; `In Review` → wait (the flow shows the waiting page until a final webhook); `Abandoned`, `Expired` → `failed`. Never call the standalone age-estimation endpoint. Delete the session after the outcome is deposited once the delete endpoint is confirmed; until then set the shortest retention in the console (documented in `docs/deployment.md`).

## What it means for the plan

1. **Task 10.1 (Yoti)**: webhook verification is RSA-PSS with a public key in configuration (Yoti's published PEM as default), not a shared secret. The test "wrong or missing signature → no state change" stays.
2. **Task 10.2 (Didit)**: add the `configure()` workflow check above, with a test that a non-ISO workflow refuses start.
3. **Both**: the webhook is a trigger, the authenticated result fetch is the truth. That makes duplicate and out-of-order webhooks harmless (Review Focus 1).
4. **Fixtures**: Task 10 needs recorded sandbox responses. They need a Yoti Hub organisation and a Didit sandbox application, both free. Until then the fixtures are written from the documented shapes and marked as such; recorded ones replace them before release.
5. **Cost per check** for the cost cap (spec 5.4): Didit $0.10 to $0.25 per flow (to re-check after the November price change); Yoti unknown until an account exists.

## What Chris needs to do (not a decision)

Before milestone 10: create a Yoti Hub organisation with an "Age verification" service in sandbox, and a Didit sandbox application, then add the keys as environment secrets of the cloud environment (`YOTI_SDK_ID`, `YOTI_API_KEY`, `DIDIT_API_KEY`, `DIDIT_WEBHOOK_SECRET`). Ask Yoti for its price per check.

**Update (milestone 10, 2026-12-06).** The drivers were built without keys, against mocks of the documented shapes. The cloud container cannot reach either provider (the egress proxy refuses both hosts), so the live check runs in GitHub Actions instead: add the keys as **repository secrets** and run the manual workflow `sandbox-commercial.yml` (secret names in its header; Yoti also needs `YOTI_NOTIFICATION_KEY`, the PEM from its notifications page, and Didit `DIDIT_WORKFLOW_ID_DOCUMENT`, the id of an "Age Verification (ISO/IEC 27566-1)" workflow). Facts re-read on 2026-12-06 that the build used: Didit has a delete endpoint (`DELETE /v3/session/<id>/delete/`, `deletion_instruction: privacy_erasure`), so the driver deletes ended sessions; Didit's auth failures are documented as 403 in one place and 401 in another; Didit's workflow object (`/v3/workflows/<id>/`) is not documented, so the template check in `packages/driver-didit/src/workflow.ts` is a guess that fails closed; Yoti's result status list differs between pages (`PROCESSING` in the API reference, `EXPIRED` on the results page): the driver handles both; Yoti's sandbox host is not documented (`YOTI_API_URL`, `YOTI_SERVICE_URL` secrets override it).

## Sources

Yoti: [Age Verification API](https://developers.yoti.com/age-verification-api), [overview](https://developers.yoti.com/age-verification/overview.md), [results](https://developers.yoti.com/age-verification/results) (2026-12-05), [notifications](https://developers.yoti.com/age-verification/notifications.md) (2026-11-29), [launch the user view](https://developers.yoti.com/age-verification/launch-the-user-view.md), [digital ID](https://developers.yoti.com/age-verification/digital-id), [sandbox](https://developers.yoti.com/age-verification/sandbox-introduction.md), [onboarding](https://developers.yoti.com/age-verification/onboarding.md).

Didit: [API full flow](https://docs.didit.me/integration/api-full-flow) (2026-10-26), [webhooks](https://docs.didit.me/integration/webhooks) (2026-10-27), [create session](https://docs.didit.me/sessions-api/create-session.md), [retrieve session](https://docs.didit.me/sessions-api/retrieve-session.md), [workflows](https://docs.didit.me/console/workflows.md), [age estimation](https://docs.didit.me/core-technology/age-estimation/overview), [sandbox](https://docs.didit.me/integration/sandbox-testing.md), [pricing](https://docs.didit.me/getting-started/pricing) (2026-10-27), [age verification solution](https://didit.me/solutions/age-verification/) (2026-12-05).
