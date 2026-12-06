# Changelog

## Unreleased

- DAC v1 JSON Schemas and test vectors in `spec/v1/` (`@herodes/spec`, MIT), with their generator `scripts/generate-dac-vectors.ts`.
- Reference client `@herodes/dac-client` (MIT): subject normalisation and `subjectFor` helpers, signed pushed requests, code redemption, lookup and deletion, answer verification with replay protection, metadata and JWKS discovery, the `gateDecision` policy and `dac-client generate-app-key`.
