# Integrating an app with a DAC service

How an app hands its age check to Herodes (or any service that speaks [DAC v1](../spec/dac-v1.md)) with the reference client [`@herodes/dac-client`](../packages/dac-client/README.md). The [example app](../apps/example-app/README.md) does all of this in about 300 lines; its end-to-end test runs it against Herodes in Chromium.

## 1. Register the app

Generate a key pair on the app's server and keep the private half there:

```sh
bun packages/dac-client/src/cli.ts generate-app-key --kid shop-2026-12
```

Give the operator of the age check service the `publicJwk`, an app id (`[a-z0-9-]{1,64}`) and the exact return URIs. The operator adds the app to the tenant (spec 8.1): its product name, which blocking page it shows, its profiles. One app id per blocking page: an app that wants the malicious-compliance page at sign-up and the restricted page for existing accounts registers two app ids, as the example app does.

Return URIs are compared as strings: `https://shop.example.org/age/return` and `https://shop.example.org/age/return/` are different URIs. Plain `http` is accepted only on a loopback host (`127.0.0.1`, `localhost`, `[::1]`), for an app in local development.

## 2. Where the gate sits

Brief 3.2a: the app signs the person in or collects the sign-up first, then asks the service, with the identifier it now vouches for.

| Gate | When | The example app |
|---|---|---|
| At sign-up | No account exists until the answer is `confirmed`. | `POST /signup` starts the check with `confirmEmail`; the account is created on `confirmed` only. |
| Existing accounts | At the next sign-in after the gate is turned on, once, after an optional grace period. | `POST /signin` asks `gateDecision(account, { mode: 'existing', graceDays })`; on `check` it starts the check with `subject: account:<id>`. |

The flow is the same for both:

```ts
const state = randomId();                       // 16 to 256 printable characters
const { redirectUrl, requestJti } = await dac.startFlow({ returnUri, state, subject });
session.dac = { requestJti, state };            // server side, with the browser session
return redirect(redirectUrl, 303);

// GET <returnUri>?code=…  (the arrival itself means nothing)
const expect = session.dac;
delete session.dac;                             // before redeeming: used once, even by two tabs
const result = expect ? await dac.redeem(query.code, expect).catch(() => 'not_confirmed') : 'not_confirmed';
```

Treat every throw as `not_confirmed`. The app cannot learn why a check did not confirm, by design (DAC 6). The session cookie must come back on the return, which is a top-level `GET` from the service's origin: `SameSite=Lax` works, `Strict` does not. If the app sets a Content Security Policy with `form-action`, it must allow the service's origin when a form's response redirects there.

## 3. Which subject to send: the five sign-in cases

A subject in a signed request is vouched for by the app (DAC 3): send only what the app or its sign-in provider has confirmed. Each case below has a test of the same name in [`apps/example-app/tests/integration.test.ts`](../apps/example-app/tests/integration.test.ts).

### Case 1: email with code, or password with a confirmed address

The app sent its own code to the address, or the person clicked the app's confirmation link after a password sign-up. The app has confirmed the address: send `email:`.

```ts
subjectFor.email(' Ana@Example.ORG ')   // 'email:ana@example.org'
```

Before the app has confirmed it (a password sign-up whose link is not clicked yet), send `confirmEmail: address` instead of a subject: the service confirms the address by code, and the person cannot change it. The example app's sign-up gate does this; afterwards it looks the person up as `email:`.

### Case 2: Google

Google confirms every address it hands out. Always `email:`, whatever else the profile says.

```ts
subjectFor.google({ email: 'Ana.Lima@gmail.com' })   // 'email:ana.lima@gmail.com'
```

No removal of dots or `+tags`: `ana.lima@gmail.com` and `analima@gmail.com` are two subjects.

### Case 3: Discord

Discord returns an address only with the `email` scope, and reports whether it is verified. A verified address is `email:`; anything else falls back to the Discord user id.

```ts
subjectFor.discord({ id: '80351110224678912', email: 'ana@example.org', verified: true })
// 'email:ana@example.org'
subjectFor.discord({ id: '80351110224678912', email: 'ana@example.org', verified: false })
// 'discord:80351110224678912'
subjectFor.discord({ id: '80351110224678912', verified: false })
// 'discord:80351110224678912'
```

### Case 4: GitHub

The address on the profile may be private and absent. Ask `GET /user/emails` for the primary address; send it when GitHub reports it verified, otherwise the numeric user id.

```ts
subjectFor.github({ id: 583231, primaryEmail: { email: 'Ana@Example.org', verified: true } })
// 'email:ana@example.org'
subjectFor.github({ id: 583231, primaryEmail: { email: 'ana@example.org', verified: false } })
// 'github:583231'
subjectFor.github({ id: 583231 })
// 'github:583231'
```

### Case 5: passkey or sign-in token only

No address and no provider: the app's own account id. It is answered only for the app that sent it (DAC 5.5): the same id from another app is another subject. The example app's existing-account gate does this.

```ts
subjectFor.account('AbC-123')   // 'account:AbC-123' (byte for byte, no lower-casing)
```

### What is shared

| Subject | A confirmation counts for |
|---|---|
| `email:` | every app of the tenant that sends the same address |
| `<provider>:` | every app of the tenant that sends the same provider subject |
| `account:` | only the app that sent it |

So prefer `email:` whenever the app has a confirmed address. One person may appear under several subjects (an `email:` in one app, a `github:` in another); each is checked once.

## 4. Later: lookup and deletion

```ts
await dac.lookup(subjectFor.account(user.id));   // 'confirmed' | 'not_confirmed', server to server
await dac.delete(subjectFor.account(user.id));   // when the account is deleted
```

A lookup answers for any subject the app can name, and takes the same time whatever the answer. A flow without `subject` or `confirmEmail` asks the person for an address the app never learns, so its result cannot be looked up later.

## 5. Check the integration

The conformance suite [`@herodes/dac-conformance`](../packages/dac-conformance/README.md) checks a client against DAC v1 (`runClientSuite`): the messages it signs and every broken answer it must refuse. A client written in another language can be checked through a small adapter that calls it.
