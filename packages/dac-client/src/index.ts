// SPDX-License-Identifier: MIT
//
// @herodes/dac-client: the reference client of the Delegated Age Check v1
// contract (spec/dac-v1.md).

export {
  type AnswerExpectation,
  type DacResult,
  type JWKSource,
  staticJwks,
  verifyAnswer,
} from './answer';
export {
  type BlockingVariant,
  createDacClient,
  type DacClient,
  type DacClientOptions,
  type StartFlowParams,
} from './client';
export { metadataUrl, type TenantMetadata } from './discovery';
export * from './errors';
export { type JtiStore, MemoryJtiStore } from './jti';
export {
  ANSWER_LIFETIME_SECONDS,
  REQUEST_LIFETIME_SECONDS,
  SKEW_SECONDS,
  TYP,
} from './sign';
export { normaliseSubject, subjectFor } from './subjects';
