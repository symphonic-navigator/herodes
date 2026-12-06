# Spike 1C: Runtime libraries on Bun

Checked 2026-12-06 · Plan milestone 1, spike 1C · Spec 2.1, 4.2, 13.5

## Result

Every library the plan names works on Bun 1.4.5 (afuera's pinned version) and survives `bun build --target=bun` into one file. One change to the plan follows: **derive keys with Bun's native `node:crypto` `argon2()` instead of `hash-wasm`**. It produces byte-identical output, runs off the event loop, and is about 1.8 times faster, which puts the v1 parameters (m 64 MiB, t 2, p 1) inside the 50 to 100 ms target without touching them.

## What was checked

A throwaway workspace (`spikes/1c`, deleted before merge) with exact versions, the test file run by `bun test` on Bun 1.4.5, against MongoDB 8 and Redis 8 on localhost and a Mailpit SMTP catcher.

| Library | Version tested | On Bun 1.4.5 | Note for the build |
|---|---|---|---|
| `hash-wasm` | 4.13.0 | Works; output equals the reference C implementation (`argon2-cffi`) | Blocks the event loop for the whole derivation; see below |
| `node:crypto` `argon2` | built into Bun 1.4.5 | Works; output equals `hash-wasm` and `argon2-cffi` | Node has the same API since 24.7, so Node 26 tooling can generate vectors |
| `jose` | 6.3.0 | ES256 sign and verify, `typ` check, local JWKS, JWK thumbprint | — |
| `@noble/ciphers`, `@noble/hashes` | 2.4.0 | XChaCha20-Poly1305, HKDF-SHA-256 | v2 takes `Uint8Array` only: `info` strings must be encoded first |
| `ajv` | 8.20.0 | Draft 2020-12 via `ajv/dist/2020.js`, `strict: true` | Import the 2020 class, not the default export |
| `yaml` | 2.9.1 | Parses config | — |
| `react`, `react-dom/server` | 19.3.1 | `renderToString` | — |
| `qrcode` | 1.5.4 | `toString(..., { type: 'svg' })` | Insert the SVG with `dangerouslySetInnerHTML`; as a child React escapes it |
| `tailwindcss`, `@tailwindcss/cli` | 4.3.5 | CLI runs under Bun, 5 KB minified CSS in 34 ms | Use `@import "tailwindcss" source(none)` plus explicit `@source` for the page files. `@parcel/watcher` postinstall is blocked by Bun; only watch mode needs it |
| `nodemailer` | 10.6.3 | SMTP send accepted by the catcher | — |
| `ioredis` | 6.1.1 | `SET ... EX NX`, `GETDEL` | afuera pins 5.11.1; 6.x works, take the current release as the plan says |
| `mongodb` | 7.10.0 | Insert and read of a 169-byte binary | Reads return `Binary`; use `.buffer` |
| `hono` | 4.13.23 | `app.request` | Same as afuera |

The bundle of all of them with `bun build --target=bun --minify` is 2.1 MB and runs.

## Argon2id timings

Parameters v1: m = 65536 KiB, t = 2, p = 1, 32-byte output. 30 runs after one warm-up; "1 vCPU" is the `oven/bun:1.4.5-slim` image with `docker run --cpus=1 --memory=512m`. The host is a cloud VM (Intel Xeon 2.3 GHz, 4 vCPU), not a laptop; no laptop was available to this spike, so the laptop row is still open and the reference host follows with `herodes bench-kdf` (Task 7.5).

| Implementation | Where | Concurrent | Median | p95 | Max event-loop stall |
|---|---|---|---|---|---|
| `hash-wasm` | 4 vCPU | 1 | 143 ms | 162 ms | 482 ms |
| `hash-wasm` | 4 vCPU | 2 | 291 ms | 317 ms | 474 ms |
| `hash-wasm` | 1 vCPU | 1 | 159 ms | 207 ms | — |
| `hash-wasm` | 1 vCPU | 2 | 316 ms | 334 ms | 488 ms |
| `node:crypto` | 4 vCPU | 1 | 79 ms | 95 ms | 1 ms |
| `node:crypto` | 4 vCPU | 2 | 89 ms | 109 ms | 1 ms |
| `node:crypto` | 4 vCPU | 4 | 108 ms | 132 ms | 6 ms |
| `node:crypto` | 1 vCPU | 1 | 87 ms | 131 ms | 1 ms |
| `node:crypto` | 1 vCPU | 2 | 198 ms | 213 ms | 48 ms |

Memory: about 64 MiB extra resident per concurrent derivation, as expected (99 MiB idle with one, 293 MiB with four).

## What it means for the plan

1. **`hash-wasm` stalls the server.** WebAssembly runs on the JavaScript thread, so while one derivation runs (140 to 160 ms here) no other request is served: the latency floor, the static pages and the probes all wait. With the default semaphore of 2 a second derivation doubles that. Moving it to a worker would fix the stall but not the speed.
2. **`node:crypto` `argon2()` fixes both.** It runs on the native thread pool, the event loop stays free, and the median is 79 to 87 ms on one derivation, inside the 50 to 100 ms target with the v1 parameters unchanged. Spec 4.2 already allows "a native binding if it passes the same vectors"; this one is built in, so it adds no dependency and no native build.
3. **Semaphore default 2 is right for one vCPU.** Two concurrent derivations on one vCPU take about 200 ms each, which is acceptable; four would queue anyway. Keep default 2, queue 16.
4. **Vectors.** Generate `derive.json` with `node:crypto` and check it in CI with `hash-wasm` as a second, independent implementation (test-only dependency), so a regression in either shows.

## Recommendation

- Task 4.1: implement `deriveKeys` with `node:crypto` `argon2('argon2id', { message, nonce, parallelism: 1, passes: 2, memory: 65536, tagLength: 32 })`; keep `hash-wasm` as a dev dependency for the cross-check test only. Update the library line in spec 4.2 in the same PR.
- Keep `ARGON2_V1` as specified; re-measure on the reference host with `herodes bench-kdf` before the release (spec 4.2).
- Pin `ioredis` 6.1.1 and the versions above when the tasks add them, as the plan says.

No decision needed from Chris.
