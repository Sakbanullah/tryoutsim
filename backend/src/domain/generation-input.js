/**
 * Request validation for `/generation-jobs` (VALIDATION §2 "generation";
 * API_ENDPOINTS §8).
 *
 * `competencyIds` is a set of leaf competency ids (`competency` rows with no
 * children); `count` is bounded. The upper bound is NOT a canonical value — see
 * the D4 open questions.
 */

import { FieldErrors, rejectUnknownFields, uniqueStringArray } from '../http/validation.js';

/** Most questions one job may request. Not a canonical value. */
export const MAX_JOB_COUNT = 100;

/** Most competencies one job may name. Not a canonical value. */
export const MAX_COMPETENCY_IDS = 20;

/** The closed difficulty set (`difficultyAiInitial`, QUESTION_SPECIFICATION). */
const DIFFICULTIES = ['easy', 'medium', 'hard'];

/**
 * Validate `POST /generation-jobs`.
 *
 * Exactly one of `difficulty` (one label for every slot) or `difficultyMix`
 * (counts per label, summing to `count`) is accepted. `reviewed_v1` plans its
 * slots from this field, so the plan is fixed at creation time.
 *
 * `workflow` selects the experiment's `specialist_v1` runner; omitting it keeps
 * the `reviewed_v1` contract unchanged for existing callers.
 *
 * @param {Record<string, unknown>} body
 * @returns {{competencyIds: string[], count: number, difficulty?: string,
 *   difficultyMix?: {easy: number, medium: number, hard: number}, workflow?: string}}
 */
export function parseGenerationRequest(body) {
  const errors = new FieldErrors();
  rejectUnknownFields(errors, body, ['competencyIds', 'count', 'difficulty', 'difficultyMix', 'workflow']);

  const workflow = body.workflow ?? 'reviewed_v1';
  if (workflow !== 'reviewed_v1' && workflow !== 'specialist_v1') {
    errors.add('workflow', 'workflow must be reviewed_v1 or specialist_v1.', 'enum');
  }

  const competencyIds = uniqueStringArray(errors, body.competencyIds, 'competencyIds', MAX_COMPETENCY_IDS);
  if (Array.isArray(body.competencyIds) && body.competencyIds.length === 0) {
    errors.add('competencyIds', 'At least one competency is required.', 'required');
  }

  const count = body.count;
  if (!Number.isSafeInteger(count) || /** @type {number} */ (count) < 1 || /** @type {number} */ (count) > MAX_JOB_COUNT) {
    errors.add('count', `count must be an integer between 1 and ${MAX_JOB_COUNT}.`, 'int_range');
  }

  const hasDifficulty = body.difficulty !== undefined && body.difficulty !== null;
  const hasMix = body.difficultyMix !== undefined && body.difficultyMix !== null;
  if (hasDifficulty === hasMix) {
    errors.add('difficulty', 'Provide exactly one of difficulty or difficultyMix.', 'exclusive');
  }

  if (hasDifficulty && (typeof body.difficulty !== 'string' || !DIFFICULTIES.includes(body.difficulty))) {
    errors.add('difficulty', `difficulty must be one of ${DIFFICULTIES.join(', ')}.`, 'enum');
  }

  /** @type {{easy: number, medium: number, hard: number} | null} */
  let difficultyMix = null;
  if (hasMix) {
    const mix = body.difficultyMix;
    if (mix === null || typeof mix !== 'object' || Array.isArray(mix)) {
      errors.add('difficultyMix', 'difficultyMix must be an object of easy, medium and hard counts.', 'object');
    } else {
      const record = /** @type {Record<string, unknown>} */ (mix);
      for (const key of Object.keys(record)) {
        if (!DIFFICULTIES.includes(key)) {
          errors.add(`difficultyMix.${key}`, `${key} is not a difficulty label.`, 'unknown_field');
        }
      }
      let total = 0;
      for (const label of DIFFICULTIES) {
        const value = record[label] ?? 0;
        if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0) {
          errors.add(`difficultyMix.${label}`, `difficultyMix.${label} must be a non-negative integer.`, 'int');
        } else {
          total += /** @type {number} */ (value);
        }
      }
      if (Number.isSafeInteger(count) && /** @type {number} */ (count) >= 1 && /** @type {number} */ (count) <= MAX_JOB_COUNT
        && total !== count) {
        errors.add('difficultyMix', `difficultyMix counts must sum to count (${count}).`, 'sum');
      }
      difficultyMix = {
        easy: /** @type {number} */ (record.easy ?? 0),
        medium: /** @type {number} */ (record.medium ?? 0),
        hard: /** @type {number} */ (record.hard ?? 0),
      };
    }
  }

  errors.throwIfAny();
  const selected = body.workflow === undefined || body.workflow === null ? {} : { workflow };
  if (hasMix) {
    return {
      competencyIds: /** @type {string[]} */ (competencyIds),
      count: /** @type {number} */ (count),
      difficultyMix,
      ...selected,
    };
  }
  return {
    competencyIds: /** @type {string[]} */ (competencyIds),
    count: /** @type {number} */ (count),
    difficulty: /** @type {string} */ (body.difficulty),
    ...selected,
  };
}
