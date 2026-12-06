# Changelog

## Unreleased

- Core and the DAC API (`@herodes/core`, milestone 5): the configuration file with its JSON Schema and fail-closed checks (`euCertifiedOnly`, `zkpOnly`, new `doubleBlindOnly`, cost caps for paid methods, return URIs of at most 512 characters); the driver API; tenant metadata and JWKS with key states `next`, `active`, `retired`; pushed requests, `start`, flows, records, codes and signed answers of equal length for both results; lookup and deletion with latency floors; the derivation semaphore. The mock driver (`@herodes/driver-mock`). Per-app `rememberConfirmations: false` (new).
- `herodes serve` now needs a configuration, MongoDB and Redis; new commands `check-config`, `generate-secret`, `generate-signing-key`. `compose.yaml` runs MongoDB, Redis and the example configuration `config/herodes.example.yaml`.

- DAC v1 JSON Schemas and test vectors in `spec/v1/` (`@herodes/spec`, MIT), with their generator `scripts/generate-dac-vectors.ts`.
- Reference client `@herodes/dac-client` (MIT): subject normalisation and `subjectFor` helpers, signed pushed requests, code redemption, lookup and deletion, answer verification with replay protection, metadata and JWKS discovery, the `gateDecision` policy and `dac-client generate-app-key`.
