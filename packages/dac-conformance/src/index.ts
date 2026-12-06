// SPDX-License-Identifier: MIT
//
// @herodes/dac-conformance: the conformance suite of the Delegated Age Check
// v1 contract (spec/dac-v1.md section 10), for services and for clients.

export { type ClientAdapter, type ClientUnderTest, type DacResult, runClientSuite } from './client';
export {
  type CheckResult,
  type CheckStatus,
  formatReport,
  type SuiteReport,
} from './report';
export {
  type AppCredentials,
  EXIT_KINDS,
  type ExitKind,
  issuerOf,
  runServiceSuite,
  type ServiceTarget,
} from './service';
export { DEFAULT_TIMING_TOLERANCE_MS } from './timing';
