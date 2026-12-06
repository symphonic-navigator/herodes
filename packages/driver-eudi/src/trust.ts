// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Issuer trust lives in the verifier sidecar, never in Herodes (spec 6.4):
// the sidecar checks each attestation's issuer against the EU AV trusted list
// through its trust validator, configured only in the stack's configuration.
// Herodes never sends a per-transaction `issuer_chain`: the sidecar would
// trust that chain instead of its configured sources.
//
// Two things the driver can still check:
//
// - The sidecar's "always-accept" mode accepts every well-formed wallet
//   response and only reports what failed in `trust_info`. A response that
//   carries `trust_info` therefore comes from a sidecar that does not enforce
//   trust, and the driver treats it as `failed` (fail closed).
// - The settings below, which the stack must give the sidecar. The manual
//   conformance workflow and the deployment docs use them.

/** False when the wallet response comes from a sidecar in always-accept mode. */
export function assertEnforcing(walletResponse: Record<string, unknown>): boolean {
  return !('trust_info' in walletResponse);
}

/**
 * Sidecar settings Herodes relies on (environment of
 * `av-srv-verifier-endpoint`). The trust validator's URL, the public URL and
 * the access certificate are the operator's and come from the stack's
 * environment.
 */
export const SIDECAR_SETTINGS: Readonly<Record<string, string>> = {
  /** Refuse responses that fail validation instead of reporting them. */
  VERIFIER_ALWAYSACCEPTWALLETRESPONSE: 'false',
  /** Plain direct_post, as the driver asks for. */
  VERIFIER_RESPONSE_MODE: 'DirectPost',
  /** The AV profile's client identifier (redirect_uri) in the mdoc handover. */
  VERIFIER_MDOC_REDIRECTURICLIENTIDINDEVICEAUTHHANDOVER: 'true',
  /** Keep presentations no longer than a flow lives (30 minutes). */
  VERIFIER_MAXAGE: 'PT30M',
  VERIFIER_PRESENTATIONS_CLEANUP_MAXAGE: 'PT30M',
  /** The sidecar logs transaction ids and response codes at INFO. */
  LOGGING_LEVEL_ROOT: 'ERROR',
};
