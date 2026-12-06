// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What makes a Didit workflow acceptable (spike 1B): only the ISO/IEC
// 27566-1 age templates lock the output to the age decision ("You receive
// the age decision and nothing else"); every other workflow returns an
// estimated age, document data or media links. So the driver refuses to
// start unless each configured workflow is such a template, of the kind the
// method names, with threshold 18 (fail closed, spec 6.3).
//
// Didit's public documentation does not describe the workflow object, so the
// recogniser looks for the template name and the threshold under the field
// names a workflow export uses; if it finds neither, the server does not
// start. The manual workflow `sandbox-commercial.yml` checks this against a
// real sandbox workflow.
//
// Behind it, every decision is checked again for evidence (`hasEvidence`): a
// decision that carries a date of birth, an age, a name, a document number
// or an image is not an ISO template's, and reports `failed`.

export type DiditMethod = 'id-document' | 'age-estimation';

export const TEMPLATE: Record<DiditMethod, string> = {
  'id-document': 'Age Verification (ISO/IEC 27566-1)',
  'age-estimation': 'Age Estimation (ISO/IEC 27566-1)',
};

const TEMPLATE_KEYS = ['template', 'template_name', 'workflow_template', 'workflow_type', 'type'];
const THRESHOLD_KEYS = ['age_threshold', 'minimum_age', 'min_age', 'threshold'];
const NESTED = ['settings', 'configuration', 'config'];

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

function strings(obj: Record<string, unknown>, keys: string[]): string[] {
  return keys.flatMap((k) => (typeof obj[k] === 'string' ? [obj[k] as string] : []));
}

function numbers(obj: Record<string, unknown>, keys: string[]): number[] {
  const out: number[] = [];
  const scopes = [obj, ...NESTED.map((n) => obj[n])].filter(
    (x): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x),
  );
  for (const scope of scopes) {
    for (const k of keys) if (typeof scope[k] === 'number') out.push(scope[k] as number);
  }
  return out;
}

/**
 * Whether a workflow object is the ISO/IEC 27566-1 template for `method` with
 * `threshold`: 18 for documents; for age estimation the configured buffer
 * above 18 (`estimationThreshold`, default 25).
 */
export function isIsoAgeTemplate(
  workflow: unknown,
  id: string,
  method: DiditMethod,
  threshold = 18,
): boolean {
  if (typeof workflow !== 'object' || workflow === null || Array.isArray(workflow)) return false;
  const w = workflow as Record<string, unknown>;
  const ids = strings(w, ['uuid', 'id', 'workflow_id']);
  if (ids.length === 0 || ids.some((x) => x !== id)) return false;
  const templates = strings(w, TEMPLATE_KEYS).map(norm);
  if (!templates.includes(norm(TEMPLATE[method]))) return false;
  // A template of another kind under another key is a contradiction: refuse.
  if (templates.some((t) => t.includes('27566') && t !== norm(TEMPLATE[method]))) return false;
  const thresholds = numbers(w, THRESHOLD_KEYS);
  return thresholds.length > 0 && thresholds.every((t) => t === threshold);
}

/** Keys that hold evidence about a person; none may carry a value in a decision. */
const EVIDENCE = new Set([
  'date_of_birth',
  'age',
  'estimated_age',
  'age_estimation',
  'first_name',
  'last_name',
  'full_name',
  'document_number',
  'personal_number',
  'identification_number',
  'address',
  'formatted_address',
  'place_of_birth',
  'nationality',
  'gender',
  'portrait_image',
  'front_image',
  'back_image',
  'full_front_image',
  'full_back_image',
  'face_image',
  'reference_image',
  'source_image',
  'target_image',
  'video_url',
  'images',
  'videos',
]);

function scalar(v: unknown): boolean {
  return (typeof v === 'string' && v !== '') || typeof v === 'number' || v === true;
}

/** Presigned media links carry images whatever their key. */
function mediaLink(v: string): boolean {
  if (!/^https?:\/\//i.test(v)) return false;
  return (
    /\.(jpe?g|png|webp|heic|mp4|webm|mov)(\?|$)/i.test(v) ||
    /[?&](X-Amz-Signature|Signature|sig|token)=/i.test(v)
  );
}

/**
 * Whether anything in a decision is evidence about the person (fail closed):
 * a value (a string, number or `true`) under one of the evidence keys, at any
 * depth, or a media link anywhere. An evidence key that only holds an object
 * (`age_estimation: { status: "Approved" }`) is looked into, not refused.
 */
export function hasEvidence(value: unknown, depth = 0, underEvidence = false): boolean {
  if (depth > 32) return true;
  if (typeof value === 'string' && mediaLink(value)) return true;
  if (underEvidence && scalar(value)) return true;
  if (Array.isArray(value)) return value.some((v) => hasEvidence(v, depth + 1, underEvidence));
  if (typeof value !== 'object' || value === null) return false;
  for (const [k, v] of Object.entries(value)) {
    if (EVIDENCE.has(k) && scalar(v)) return true;
    if (EVIDENCE.has(k) && Array.isArray(v)) {
      if (hasEvidence(v, depth + 1, true)) return true;
      continue;
    }
    if (hasEvidence(v, depth + 1)) return true;
  }
  return false;
}
