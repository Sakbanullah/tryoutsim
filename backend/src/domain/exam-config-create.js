/**
 * `POST /exam-configs` — the values a new `provisional` version may carry (API_ENDPOINTS §2, PRD FR-E5).
 *
 * The request names only what a person may type. Everything a caller could otherwise forge — the pathway, the
 * provenance, the item count, the version and the evidence hash — is derived here. A value the route cannot derive
 * is refused, never defaulted: a config without a documented basis cannot exist (CPNS_2026_REGULATIONS §4.2).
 *
 * Pure: no clock, no database.
 */

import { createHash } from 'node:crypto';
import { validationError } from '../errors.js';

/** The only pathway this product serves (AGENTS.md constraint 2). */
export const CONFIG_PATHWAY = 'CPNS';

/** The provenance of a config created here: it ships with the app, it is not migrated legacy evidence. */
const CONFIG_PROVENANCE = 'seed';

/** The evidence tiers a `basis_ref` row may carry (DATABASE_SCHEMA §2 `basis_ref_tier_check`). */
export const BASIS_TIERS = Object.freeze([
  'VERIFIED-2026', 'VERIFIED-CURRENT', 'HISTORICAL', 'VERIFIED-ABSENCE', 'UNVERIFIED', 'EVIDENCE-BACKED-NOT-CPNS-2026',
]);

/** The threshold modes a config may carry (SCORING_METHODOLOGY §5). */
export const THRESHOLD_MODES = Object.freeze(['per_subtest_and_total', 'per_subtest_only', 'total_only', 'none']);

/** The fields each threshold mode requires; any other value field must be absent (`thresholds_values_check`). */
const THRESHOLD_FIELDS = Object.freeze({
  per_subtest_and_total: ['TWK', 'TIU', 'TKP', 'total'],
  per_subtest_only: ['TWK', 'TIU', 'TKP'],
  total_only: ['total'],
  none: [],
});

/**
 * The `regulatoryBasisHash` of CPNS_2026_REGULATIONS §4.3: sha256 over the ordered `BasisRef[]`, each ref reduced to
 * its identifying fields. Two configs citing the same evidence in the same order share one hash, so an approval
 * bound to it applies to both.
 * @param {Array<{document: string, number: string, tier: string, examYear: number, pathway: string, scope: string, sourceUrl: string}>} basisRefs
 * @returns {string} hex digest
 */
export function regulatoryBasisHash(basisRefs) {
  const parts = basisRefs.map((ref, index) => {
    // The create parser also fills the row's own fields (see `seenBasis` below); only the documented ref shape counts.
    if (typeof ref.document !== 'string' || typeof ref.number !== 'string' || typeof ref.tier !== 'string') {
      throw new TypeError(`basisRefs[${index}] is not a BasisRef.`);
    }
    return [ref.document, ref.number, ref.tier, ref.examYear, CONFIG_PATHWAY, ref.scope, ref.sourceUrl].join('|');
  });
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

/** A field failure in the shape `parseBody` reports. */
const fail = (path, rule, message) => ({ path, message, rule });

/** The key every path that changes the usable-config set locks first (AUD-99); exported so all callers share one name. */
export const RESOLVE_LOCK = 'exam_config:resolve';

/**
 * The `configVersion` a new config takes: one above the highest version carried by `exam_config` or recorded in
 * `provisional_approval` for the id. An approval is bound to `(configId, configVersion)`, so reusing a version that
 * already has an approval would silently inherit it.
 * @param {number | null | undefined} maxConfig `MAX(exam_config.configVersion)` for this id
 * @param {number | null | undefined} maxApproval `MAX(provisional_approval.configVersion)` for this id
 * @returns {number}
 */
export function nextConfigVersion(maxConfig, maxApproval) {
  return Math.max(maxConfig ?? 0, maxApproval ?? 0) + 1;
}

/**
 * Read a whole number in `[min, max]`, or `undefined` when the value is not one.
 * @returns {number | undefined}
 */
function wholeOrUndefined(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

/**
 * Validate the create body and derive the row fields. Every failure is collected into one `VALIDATION_FAILED`.
 * @param {unknown} body the raw request body (already `JSON.parse`d by the server)
 * @param {{takenIds: string[]}} input `takenIds`: ids that already have a row, read under the resolution lock
 *   (`exam_config` is keyed by id alone, so a create never adds a version to an existing id)
 * @returns {{config: object, basisRefs: object[], thresholds: {mode: string} & Record<string, number> | null,
 *   acknowledgedWarnings: string[]}}
 * @throws {import('../errors.js').AppError} `VALIDATION_FAILED`
 */
export function parseCreateConfig(body, { takenIds }) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError([fail('', 'type', 'Body must be a JSON object.')]);
  }
  const input = /** @type {Record<string, any>} */ (body);
  const fields = [];
  const known = ['id', 'examYear', 'state', 'durationMinutes', 'counts', 'weights', 'maxScore', 'scoringVersion', 'thresholds', 'basisRefs', 'notice', 'acknowledgedWarnings'];
  for (const key of Object.keys(input)) {
    if (!known.includes(key)) fields.push(fail(key, 'unknown_field', `${key} is not accepted here.`));
  }

  // Identity and the two values that are stored on the row.
  const id = typeof input.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.id) ? input.id : undefined;
  if (id === undefined) fields.push(fail('id', 'id_format', 'id must be 1–128 characters of letters, digits, dot, underscore or hyphen.'));
  else if (takenIds.includes(id)) {
    fields.push(fail('id', 'id_exists', `A config with id ${id} already exists; it cannot be created again.`));
  }
  if (input.state !== 'provisional') {
    fields.push(fail('state', 'enum', 'state must be provisional: a new config is never marked verified here.'));
  }
  const examYear = wholeOrUndefined(input.examYear, 2000, 2100);
  if (examYear === undefined) fields.push(fail('examYear', 'int_range', 'examYear must be a year between 2000 and 2100.'));
  const durationMinutes = input.durationMinutes === null ? null : wholeOrUndefined(input.durationMinutes, 1, 600);
  if (durationMinutes === undefined) fields.push(fail('durationMinutes', 'int_range', 'durationMinutes must be null or 1–600.'));

  // Structure: the counts must add up, the weights must be the ones the schema allows.
  const counts = input.counts ?? {};
  const twkCount = wholeOrUndefined(counts.twk, 0, 500);
  const tiuCount = wholeOrUndefined(counts.tiu, 0, 500);
  const tkpCount = wholeOrUndefined(counts.tkp, 0, 500);
  if (twkCount === undefined || tiuCount === undefined || tkpCount === undefined) {
    fields.push(fail('counts', 'int_range', 'counts.twk, counts.tiu and counts.tkp must be whole numbers of at least 0.'));
  }
  const weights = input.weights ?? {};
  const twkWeight = [0, 5].includes(weights.twk) ? weights.twk : undefined;
  const tiuWeight = [0, 5].includes(weights.tiu) ? weights.tiu : undefined;
  if (twkWeight === undefined || tiuWeight === undefined) {
    fields.push(fail('weights', 'enum', 'weights.twk and weights.tiu must be 0 or 5.'));
  }
  const tkpMin = wholeOrUndefined(weights.tkpMin, 1, 5);
  const tkpMax = wholeOrUndefined(weights.tkpMax, 1, 5);
  if (tkpMin === undefined || tkpMax === undefined || tkpMin > tkpMax) {
    fields.push(fail('weights', 'int_range', 'weights.tkpMin and weights.tkpMax must be 1–5 with tkpMin ≤ tkpMax.'));
  }
  const maxScore = wholeOrUndefined(input.maxScore, 1, 10_000);
  if (maxScore === undefined) fields.push(fail('maxScore', 'int_range', 'maxScore must be a whole number above 0.'));
  const scoringVersion = wholeOrUndefined(input.scoringVersion, 1, 1000);
  if (scoringVersion === undefined) fields.push(fail('scoringVersion', 'int_range', 'scoringVersion must be a whole number above 0.'));
  if (typeof input.notice !== 'string' || input.notice.trim().length === 0) {
    fields.push(fail('notice', 'non_empty', 'notice must say what the config is and is not.'));
  }

  // Thresholds: the mode decides which values are required and which must be absent.
  const thresholdsInput = input.thresholds;
  const mode = thresholdsInput && typeof thresholdsInput === 'object' && !Array.isArray(thresholdsInput) ? thresholdsInput.mode : undefined;
  /** @type {Record<string, number>} */
  const thresholdValues = {};
  if (!THRESHOLD_MODES.includes(mode)) {
    fields.push(fail('thresholds.mode', 'enum', `thresholds.mode must be one of ${THRESHOLD_MODES.join(', ')}.`));
  } else {
    for (const key of THRESHOLD_FIELDS[mode]) {
      const value = wholeOrUndefined(thresholdsInput[key], 0, 10_000);
      if (value === undefined) fields.push(fail(`thresholds.${key}`, 'int_range', `thresholds.${key} is required for mode ${mode}.`));
      else thresholdValues[key] = value;
    }
    for (const key of Object.keys(thresholdsInput)) {
      if (key !== 'mode' && !THRESHOLD_FIELDS[mode].includes(key)) {
        fields.push(fail(`thresholds.${key}`, 'unknown_field', `thresholds.${key} is not allowed for mode ${mode}.`));
      }
    }
  }

  // Evidence: at least one documented basis, every ref complete (CPNS_2026_REGULATIONS §4.2).
  const basisRefsInput = Array.isArray(input.basisRefs) ? input.basisRefs : null;
  if (basisRefsInput === null || basisRefsInput.length === 0) {
    fields.push(fail('basisRefs', 'min_items', 'At least one basis ref is required: a value without a documented basis is refused.'));
  }
  const seenBasis = new Set();
  const basisRefs = (basisRefsInput ?? []).map((ref, index) => {
    const path = `basisRefs[${index}]`;
    if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) {
      fields.push(fail(path, 'type', `${path} must be an object.`));
      return null;
    }
    const text = (name, max) => (typeof ref[name] === 'string' && ref[name].trim().length > 0 && ref[name].length <= max ? ref[name].trim() : undefined);
    const document = text('document', 300);
    const number = text('number', 100);
    const scope = text('scope', 500);
    const sourceUrl = text('sourceUrl', 2000);
    const tier = BASIS_TIERS.includes(ref.tier) ? ref.tier : undefined;
    const year = wholeOrUndefined(ref.examYear, 1900, 2100);
    for (const [name, value] of [['document', document], ['number', number], ['tier', tier], ['examYear', year], ['scope', scope], ['sourceUrl', sourceUrl]]) {
      if (value === undefined) fields.push(fail(`${path}.${name}`, 'required', `${path}.${name} is required.`));
    }
    if (ref.pathway !== undefined && ref.pathway !== CONFIG_PATHWAY) {
      fields.push(fail(`${path}.pathway`, 'enum', `${path}.pathway must be ${CONFIG_PATHWAY}.`));
    }
    if (sourceUrl !== undefined && !/^https?:\/\/\S+$/.test(sourceUrl)) {
      fields.push(fail(`${path}.sourceUrl`, 'url', `${path}.sourceUrl must be an http(s) URL.`));
    }
    if (number !== undefined) {
      // The stored basis ref is keyed by the instrument's number within the config, so a repeat cannot be stored.
      if (seenBasis.has(number)) fields.push(fail(`${path}.number`, 'unique_items', `${path}.number repeats an earlier basis ref.`));
      seenBasis.add(number);
    }
    return { document, number, tier, examYear: year, scope, sourceUrl };
  });

  const acknowledgedWarnings = input.acknowledgedWarnings;
  if (!Array.isArray(acknowledgedWarnings) || !acknowledgedWarnings.every((w) => typeof w === 'string')) {
    fields.push(fail('acknowledgedWarnings', 'type', 'acknowledgedWarnings must be an array of warning ids.'));
  }

  if (fields.length > 0) throw validationError(fields);

  const itemCount = twkCount + tiuCount + tkpCount;
  const refs = /** @type {object[]} */ (basisRefs);
  return {
    config: {
      id,
      pathway: CONFIG_PATHWAY,
      examYear,
      state: 'provisional',
      dataProvenance: CONFIG_PROVENANCE,
      durationMinutes,
      itemCount,
      twkCount,
      tiuCount,
      tkpCount,
      twkWeight,
      tiuWeight,
      tkpWeightMin: tkpMin,
      tkpWeightMax: tkpMax,
      maxScore,
      notice: input.notice.trim(),
      scoringVersion,
      regulatoryBasisHash: regulatoryBasisHash(refs),
    },
    basisRefs: refs,
    thresholds: mode === 'none' ? null : { mode, ...thresholdValues },
    acknowledgedWarnings,
  };
}
