# Example app

License: MIT (see `LICENSE`) · Guide: [docs/integration.md](../../docs/integration.md)

A tiny app that delegates its age check to a DAC service with [`@herodes/dac-client`](../../packages/dac-client/README.md): Hono on Bun, in-memory accounts and sessions, plain HTML. It shows both places a gate can sit (brief 3.2a), each registered as its own app so each shows its own blocking page:

| Gate | App id | Blocking page | Subject |
|---|---|---|---|
| Sign-up: no account before `confirmed` | `example-signup` | malicious compliance | `confirmEmail` (the service confirms the address), later `email:` |
| Existing accounts: once, at the next sign-in | `example-existing` | restricted | `account:<id>` |

After a confirmed check the account page offers a lookup ("Ask the age check service again"), server to server.

It is a demo, not a template for production: accounts and sessions live in unbounded in-memory maps, and "sign in" takes a bare username. What it does get right and a real app should copy: the request is signed on the server only, `state` and the request `jti` stay in the server-side session and are used once (removed before `redeem`), every throw counts as `not_confirmed`, the session id is replaced on sign-in, cross-site form posts are refused, and the session cookie is `SameSite=Lax` so it comes back with the return from the service.

## Run it against a local Herodes

1. Make two keys: `bun packages/dac-client/src/cli.ts generate-app-key --kid example-signup-1`, and the same with `example-existing-1`.
2. Register both apps with the tenant (spec 8.1), with return URIs `http://localhost:3000/signup/return` and `http://localhost:3000/signin/return` (http is accepted on loopback hosts only), `maliciousCompliance: true` for `example-signup` and `false` for `example-existing`, and the mock driver's methods.
3. Start it:

```sh
DAC_ISSUER=http://127.0.0.1:8080/t/demo \
DAC_SIGNUP_KID=example-signup-1 DAC_SIGNUP_PRIVATE_JWK='{"kty":"EC",…}' \
DAC_EXISTING_KID=example-existing-1 DAC_EXISTING_PRIVATE_JWK='{"kty":"EC",…}' \
pnpm --filter @herodes/example-app start   # http://localhost:3000
```

Other variables: `EXAMPLE_PUBLIC_URL` (default `http://localhost:3000`), `DAC_SIGNUP_APP_ID`, `DAC_EXISTING_APP_ID`, `EXAMPLE_GRACE_DAYS` (default 0), `EXAMPLE_HOSTNAME` (listen address, default `127.0.0.1`).

## Tests

`e2e/tests/example-app.test.ts` runs it against Herodes and the mock driver in Chromium: sign-up with code, confirmed, lookup by `email:`; an existing account, confirmed, lookup by `account:`, no second check at the next sign-in; and a not-confirmed check. `tests/integration.test.ts` holds the five sign-in cases of the integration guide.
