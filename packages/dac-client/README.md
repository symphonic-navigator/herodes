# @herodes/dac-client

License: MIT (see `LICENSE`) · Contract: [Delegated Age Check v1](../../spec/dac-v1.md)

The reference client of the Delegated Age Check (DAC) v1 contract, for apps that hand the age check to a DAC service such as Herodes. It runs on the app's **server**, under Bun for now (the package exports its TypeScript source; a Node build comes when it is published): it signs every message with the app's key, so it must never be bundled into a browser.

What it does:

- **Subjects** (DAC 3): `normaliseSubject` and `subjectFor.*` for the common sign-in cases. The same function normalises on the Herodes server, so both sides derive the same bytes.
- **Flows** (DAC 5.1 to 5.4): `startFlow` pushes a signed request and returns the URL to send the browser to; `redeem` exchanges the returned `code` and verifies the answer.
- **Lookup and deletion** (DAC 5.5, 5.7): `lookup` and `delete`, server to server.
- **Answer verification** (DAC 5.6, 9.4): signature against the tenant's JWKS, `alg`, `typ`, `iss`, `aud`, `exp` (30 s skew), `req`, `state`, no unknown claims, and `jti` replay. Each rejection is a `DacAnswerError` whose `reason` names the rule, matching `spec/v1/vectors/answers.json`.
- **Discovery** (DAC 4.2): metadata from `https://<host>/.well-known/dac/t/<tenant>`, JWKS cached for at most an hour and refetched once on an unknown `kid` (at most once a minute). Every endpoint must be on the issuer's origin; redirects are never followed.
- **Gate policy** (brief 3.2a): `gateDecision` says whether an account must go through the check now.
- **Keys**: `dac-client generate-app-key --kid <kid>`.

All times are NumericDate seconds. Error messages are static and never carry a subject, code, state or token, so an app can log them.

## Set up

```sh
bun packages/dac-client/src/cli.ts generate-app-key --kid shop-2026-12   # bin: dac-client
```

It prints `{"privateJwk": …, "publicJwk": …}`. Put `privateJwk` into the app server's secrets; give `publicJwk`, the app id and the return URI to the operator of the age check service, who registers them.

```ts
import { createDacClient, MemoryJtiStore, subjectFor } from '@herodes/dac-client';

const dac = createDacClient({
  issuer: 'https://age.example.org/t/acme',
  appId: 'shop',
  privateJwk: JSON.parse(process.env.DAC_PRIVATE_JWK!),
  kid: 'shop-2026-12',
  jtiStore: new MemoryJtiStore(), // one instance; see "Several instances" below
});
```

## The flow

```ts
// 1. The person needs a check (see "When to check").
const state = crypto.randomUUID(); // 36 printable characters
const { redirectUrl, requestJti } = await dac.startFlow({
  returnUri: 'https://shop.example.org/age/return',
  state,
  subject: subjectFor.google({ email: googleProfile.email }),
});
session.dac = { state, requestJti };   // with the browser session, server side
return redirect(redirectUrl, 303);

// 2. The browser comes back to returnUri?code=… (the arrival itself means nothing).
const result = await dac.redeem(query.code, session.dac);  // within 60 s
delete session.dac;
if (result === 'confirmed') await markConfirmed(account, now);
```

`redeem` returns `'confirmed'` or `'not_confirmed'` and throws for anything it cannot trust (`DacAnswerError`, `DacServiceError`, `DacUsageError`); treat a throw as not confirmed. The app cannot learn why a check did not confirm, by design (DAC 6).

Later, server to server, without the person:

```ts
await dac.lookup(subjectFor.account(user.id));   // 'confirmed' | 'not_confirmed'
await dac.delete(subjectFor.account(user.id));   // when the account is deleted
```

## Which subject to send

A subject in a signed request is vouched for by the app (DAC 3): send only what the app or its sign-in provider has confirmed. Without `subject` the service asks the person; with `confirmEmail` it confirms an address the app knows but has not confirmed.

| Sign-in | Send | Why |
|---|---|---|
| Email with code, or password with a confirmed address | `subjectFor.email(address)` | The app confirmed it. Before that, send `confirmEmail: address` instead. |
| Google | `subjectFor.google({ email })` | Google has confirmed the address: always `email:`. |
| Discord | `subjectFor.discord({ id, email, verified })` | `email:` only with the `email` scope and `verified: true`; otherwise `discord:<user id>`. |
| GitHub | `subjectFor.github({ id, primaryEmail })` | The primary address from `GET /user/emails` when `verified`; it may be private, then `github:<user id>`. |
| Passkey or sign-in token only | `subjectFor.account(id)` | The app's own id; answered only for this app. |

```ts
subjectFor.email(' Ana@Example.ORG ');                    // 'email:ana@example.org'
subjectFor.google({ email: 'Ana@gmail.com' });              // 'email:ana@gmail.com'
subjectFor.discord({ id: '80351110224678912', email: 'ana@example.org', verified: false });
                                                            // 'discord:80351110224678912'
subjectFor.github({ id: 583231, primaryEmail: { email: 'Ana@Example.org', verified: true } });
                                                            // 'email:ana@example.org'
subjectFor.github({ id: 583231 });                          // 'github:583231'
subjectFor.account('AbC-123');                              // 'account:AbC-123'
```

`email:` and provider subjects are shared across the tenant's apps: a person confirmed for one app is confirmed for another that sends the same subject. `account:` subjects are not.

## When to check

```ts
import { gateDecision } from '@herodes/dac-client';

gateDecision(account, { mode: 'signup', graceDays: 0 }, now);     // new accounts: check before use
gateDecision(account, { mode: 'existing', graceDays: 30 }, now);  // existing accounts: grace, then check
```

`account` is `{ confirmedAt?, gateStartedAt? }`: when the app recorded a `confirmed` answer, and when it started the grace period for that account (for example when it turned the gate on). A confirmed account is allowed; `signup` checks every unconfirmed account; `existing` allows until `gateStartedAt + graceDays` and checks from that moment on; an account without `gateStartedAt` is checked. The function does nothing else: keep the grace period shorter than the window the applicable law allows for existing accounts.

## Several instances

`MemoryJtiStore` remembers answer `jti`s in one process. With several app instances, implement `JtiStore` on shared storage: `seenBefore(jti, exp)` must check and remember atomically and keep the `jti` until `exp + 30`. With Redis:

```ts
const jtiStore = {
  async seenBefore(jti: string, exp: number) {
    return (await redis.set(`dac:jti:${jti}`, '1', 'EXAT', exp + 30, 'NX')) === null;
  },
};
```

## Tests

```sh
pnpm --filter @herodes/dac-client test
```

The tests run every vector of `spec/v1/vectors/subjects.json` and `answers.json`, check every signed message against the JSON Schemas in `spec/v1/schemas/`, and drive the client against a fake service with a mocked `fetch`.
