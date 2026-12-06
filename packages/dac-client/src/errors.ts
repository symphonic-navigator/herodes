// SPDX-License-Identifier: MIT
//
// Errors of the DAC client. Messages are static and never carry a subject,
// code, state, token or anything a service sent, so an app can log them.

/** Base class of every error this package throws. */
export class DacClientError extends Error {
  override name = 'DacClientError';
}

/** A subject that is not valid under DAC 3. */
export class DacSubjectError extends DacClientError {
  override name = 'DacSubjectError';
  constructor() {
    super('invalid DAC subject');
  }
}

/** Input the app passed that the contract does not allow (checked before any request). */
export class DacUsageError extends DacClientError {
  override name = 'DacUsageError';
}

/**
 * Why an answer was rejected. The names match the `reason` of the vectors in
 * spec/v1/vectors/answers.json; `replay` is the one the vectors cannot hold.
 */
export type DacAnswerReason =
  | 'malformed'
  | 'alg'
  | 'typ'
  | 'header_key'
  | 'crit'
  | 'kid'
  | 'signature'
  | 'missing_claim'
  | 'extra_claim'
  | 'claim_type'
  | 'result'
  | 'iss'
  | 'aud'
  | 'req'
  | 'state'
  | 'answer_lifetime'
  | 'expired'
  | 'replay';

/** An answer that must not be acted on (DAC 9.4). */
export class DacAnswerError extends DacClientError {
  override name = 'DacAnswerError';
  constructor(readonly reason: DacAnswerReason) {
    super(`DAC answer rejected: ${reason}`);
  }
}

/** The service could not be reached, refused the request or answered outside the contract. */
export class DacServiceError extends DacClientError {
  override name = 'DacServiceError';
  constructor(
    message: string,
    /** HTTP status, when the service answered at all. */
    readonly status?: number,
    /** `invalid_request` or `slow_down` (DAC 5.1), when the service said so. */
    readonly error?: 'invalid_request' | 'slow_down',
  ) {
    super(message);
  }
}
