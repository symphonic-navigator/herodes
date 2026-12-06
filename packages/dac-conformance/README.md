# @herodes/dac-conformance

License: MIT (see `LICENSE`) · Contract: [Delegated Age Check v1](../../spec/dac-v1.md), section 10

The conformance suite of the Delegated Age Check (DAC) v1 contract. It checks a **service** (an age check service tenant, such as Herodes) or a **client** (what an app runs on its server, such as `@herodes/dac-client`) from the outside, against the contract and the JSON Schemas in `spec/v1/schemas/`. Like the reference client it runs under Bun and exports its TypeScript source.

Each run returns a report: one line per check, `pass`, `fail` or `skip`, with the DAC section it checks and a short static reason on failure. Reasons never contain a key, code, token or subject, so a report can be shared as it is. `formatReport(report)` renders it as text.

## The service suite

```ts
import { formatReport, runServiceSuite } from '@herodes/dac-conformance';

const report = await runServiceSuite({
  metadataUrl: 'https://age.example.org/.well-known/dac/t/acme',
  app: { appId: 'conformance', privateJwk, kid: 'conformance-1', returnUri: 'https://app.example.org/age/return' },
  otherApp: { appId: 'conformance-2', privateJwk: privateJwk2, kid: 'conformance-2' },   // optional
  driveBrowser: async (startUrl, end, subject) => { /* take a browser to `end`; return the URL it was sent back to */ },
  requestFor: (end) => (end === 'no_method' ? { profile: 'paid-only' } : undefined),  // optional
});
console.log(formatReport(report));
```

It checks:

| Area | Checks |
|---|---|
| Discovery (4.2) | Metadata valid against the schema, issuer equal to the metadata URL's, every endpoint on the issuer's origin; the JWKS lists public EC P-256 keys with a `kid` and no private part. |
| Pushed requests (5.1) | A valid request gets `201` and a `request_uri`. Refused with exactly `400 {"error":"invalid_request"}`: not a JWS, `alg: none`, another key under the registered `kid`, an unknown `kid`, a header `alg` other than `ES256`, the wrong `typ`, a `jwk` header, an unknown `crit`, expired, issued 60 s in the future, living 121 s, another `aud`, an unknown `iss`, a `return_uri` with a slash or a query added, a 15-character `state`, no `state`, a 15-character `jti`, `subject` with `confirm_email`, a replayed `jti`. |
| Start (5.2) | An unknown `request_uri` and a used one never redirect; a `request_uri` opened once does not open again for a second browser. |
| Every end of a flow (5.3, 5.4, 6) | For each end the service can produce (confirmed, not old enough, abort, back, technical failure, outage, no method, timeout, still-running block): a return to exactly `return_uri?code=<43 characters>` (no other parameter, no fragment), and an answer that verifies against the JWKS, matches the schema, carries exactly the claims of 5.6 with `req`, `state`, `exp = iat + 300`, and `confirmed` only for the confirmed end. |
| Codes (5.4) | A second redemption is refused, for every end; a code presented by another app is refused and stays valid for its own app. |
| Uniform outcome (6) | Every end answers with the same status, headers (but `Date`) and size, without a cookie; the token endpoint takes the same time for every end and for refusals, within a tolerance (default 100 ms). |
| Token, lookup, deletion refusals (5.4, 5.5, 5.7) | The same set as for pushed requests (not a JWS, unsigned, another key, unknown `kid`, other `alg`, wrong `typ`, `jwk`, `crit`, expired, future, 121 s, other `aud`, unknown `iss`, short `jti`), plus an unknown code, no subject and a replayed `jti`. They carry a live code or a confirmed subject, so a service that skipped a check would answer instead of refusing; afterwards the code still redeems and the subject is still confirmed. Every refusal of the whole run has the same bytes. |
| Lookup (5.5, 7) | Confirmed, blocked and unknown subjects get valid answers with `req` = the lookup's `jti` and no `state`, of one size, in the same time; an `account:` subject is answered only for the app that confirmed it. |
| Deletion (5.7, 7) | `204` without a body whether or not a record existed, in the same time; the subject is `not_confirmed` afterwards. |
| Answers (5.6) | Every answer has its own `jti`. |

`driveBrowser` is the one part the service under test supplies, because only the service knows how to make its proof source end a flow in a given way. For Herodes it is a browser (in-process, or Chromium through Playwright) and the mock driver; see `apps/server/tests/conformance.test.ts` and `e2e/tests/conformance.test.ts`. The `blocked` end reuses the subject that has just ended `not_old_enough`. Leave out ends a service cannot produce with `ends`; their checks are not run.

Against a running server mind its rate limits: a whole run pushes about 34 requests and opens `start` about 24 times. Herodes' defaults allow 10 `start`s per client address in 10 minutes, so raise `rateLimits.startPer10Minutes` for the run, or run fewer `ends` at a time.

### From the command line

```sh
bun packages/dac-conformance/src/cli.ts service target.json                 # no browser: flow checks skipped
bun packages/dac-conformance/src/cli.ts service target.json --interactive   # you click through each end
```

`target.json` holds `metadataUrl`, `app` (`appId`, `kid`, `privateJwk`, `returnUri`), optionally `otherApp`, `ends`, `profiles` (a profile per end, e.g. `{"no_method": "paid-only"}`) and `timingToleranceMs`. It holds a private key: keep it out of the repository. With `--interactive` the suite prints each start URL and what to do there, and waits for the URL the browser was sent back to (the return URI does not need to load). Exit code 0 when every check passed, 1 when one failed, 2 on a usage error, 3 when none failed but some were skipped (the report then says `PASSED, INCOMPLETE`: such a run is not a conformance result).

## The client suite

```ts
import { createDacClient, MemoryJtiStore } from '@herodes/dac-client';
import { runClientSuite } from '@herodes/dac-conformance';

const report = await runClientSuite({
  create: (o) => createDacClient({ ...o, jtiStore: new MemoryJtiStore({ now: o.now }) }),
});
```

The suite plays the service: it hands the client a `fetch` that serves metadata, a JWKS and every endpoint, and a clock. `create` builds a fresh client from `{ issuer, appId, privateJwk, kid, fetch, now }` and returns an object with `startFlow`, `redeem`, `lookup` and optionally `delete`; a client in another language can be wrapped in such an adapter. It checks:

- Every message the client signs (pushed request, redeem assertion, lookup, deletion): form-encoded, one field, a valid JWS with the registered `kid`, the right `typ`, valid against the schema, `iss`, `aud`, at most 120 s of life, `iat` near now; subjects normalised (DAC 3); the browser sent to the start endpoint with nothing but the `request_uri`.
- Valid `confirmed` and `not_confirmed` answers are accepted, for flows and lookups.
- Refused: an answer with an extra claim, without `req`, without `state`, from another issuer, for another app, to another request, with another `state`, expired, living 600 s, signed by another key, under an unknown `kid`, with another `alg`, with `typ` `JWT`, with a `jwk` header, with an unknown `crit`, with a result other than the two, unsigned, a `400` refusal, a replayed answer `jti`, a lookup answer that carries `state` or answers another lookup.
- A redirect is never followed with a signed message.
- Every message it signs has its own `jti`.

## Tests

```sh
pnpm --filter @herodes/dac-conformance test   # the client suite against @herodes/dac-client, and broken clients
pnpm --filter @herodes/server test            # includes the service suite against Herodes, and broken servers
pnpm e2e                                      # includes the service suite against Herodes in Chromium
```
