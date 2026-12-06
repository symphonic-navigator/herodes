// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one question the driver asks (spec 6.4): `age_over_18`, and nothing
// else, from the EU proof-of-age attestation (method `av-app`) or from the
// PID of a scheme-conforming wallet (method `wallet`). Nothing else is
// requested, so nothing else can be returned. `intent_to_retain: false` tells
// the wallet that the verifier does not keep the value.

export type EudiMethod = 'av-app' | 'wallet';

/** The attestation each method asks for: its mdoc docType and the namespace of `age_over_18`. */
export const ATTESTATION: Record<EudiMethod, { docType: string; namespace: string }> = {
  'av-app': { docType: 'eu.europa.ec.av.1', namespace: 'eu.europa.ec.av.1' },
  wallet: { docType: 'eu.europa.ec.eudi.pid.1', namespace: 'eu.europa.ec.eudi.pid.1' },
};

/** The DCQL credential query id; the wallet response is keyed by it. */
export const CREDENTIAL_ID = 'age';
export const CLAIM = 'age_over_18';

export interface DcqlQuery {
  credentials: [
    {
      id: typeof CREDENTIAL_ID;
      format: 'mso_mdoc';
      meta: { doctype_value: string };
      claims: [{ path: [string, typeof CLAIM]; intent_to_retain: false }];
    },
  ];
}

export function dcqlQuery(method: EudiMethod): DcqlQuery {
  const { docType, namespace } = ATTESTATION[method];
  return {
    credentials: [
      {
        id: CREDENTIAL_ID,
        format: 'mso_mdoc',
        meta: { doctype_value: docType },
        claims: [{ path: [namespace, CLAIM], intent_to_retain: false }],
      },
    ],
  };
}
