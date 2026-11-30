/**
 * The seven question lifecycle states and every legal edge
 * (QUESTION_SPECIFICATION §3). This is a transition *guard*: it decides whether a
 * transition may be attempted, never writes history. `question.lifecycle` is a cache
 * derivable from the append-only `question_review` / `validation_record` rows
 * (DATABASE_SCHEMA §2); append-only is the database's job (T-2, T-4, T-5), not this file's.
 */

import { conflict } from '../errors.js';

/** The seven states; nothing else is a lifecycle value. */
export const LIFECYCLE_STATES = Object.freeze([
  'draft', 'ai_validated', 'human_reviewed', 'active', 'quarantined', 'rejected', 'archived',
]);

/** `from → to`: the only edges §3.2 draws. */
export const LEGAL_TRANSITIONS = Object.freeze({
  draft: Object.freeze(['ai_validated', 'quarantined', 'human_reviewed', 'rejected']),
  ai_validated: Object.freeze(['human_reviewed', 'rejected']),
  human_reviewed: Object.freeze(['active']),
  active: Object.freeze(['quarantined', 'archived']),
  quarantined: Object.freeze(['human_reviewed', 'rejected', 'active']),
  rejected: Object.freeze([]),
  archived: Object.freeze([]),
});

/**
 * Whether `from → to` is one of §3.2's edges.
 * @param {string} from
 * @param {string} to
 * @returns {boolean}
 */
export function isLegalTransition(from, to) {
  return Array.isArray(LEGAL_TRANSITIONS[/** @type {keyof typeof LEGAL_TRANSITIONS} */ (from)]) &&
    LEGAL_TRANSITIONS[/** @type {keyof typeof LEGAL_TRANSITIONS} */ (from)].includes(to);
}

/**
 * Refuse an edge §3.2 does not draw. Every refusal is the same `409 illegal_transition`
 * (API_SPECIFICATION §7.1), so the reason does not vary by which edge was attempted.
 * @param {string} from
 * @param {string} to
 * @returns {never | void} throws when illegal
 */
export function assertTransition(from, to) {
  if (!isLegalTransition(from, to)) {
    throw conflict('question', 'illegal_transition', `A question cannot move from ${from} to ${to}.`);
  }
}

/** Activities and decisions of `question_review` (QUESTION_SPECIFICATION §4). */
export const REVIEW_DECISIONS = Object.freeze(['accepted', 'edited', 'rejected', 'reported', 'repaired', 'withdrawn']);
export const REVIEW_ACTIVITIES = Object.freeze(['content', 'batch_decision', 'sample_review', 'report_triage', 'repair']);

/**
 * §3.3: the single eligibility rule, identical for every origin. `dynamicEligible` is true iff the
 * lifecycle is `active` **and** the latest validation record passed for the content stored now.
 * `answerKeyValidatedAt`, review and sampling are **not** inputs (AUD-95, 2026-11-14): the key is
 * checked by V-06/V-13 on every write.
 *
 * @param {{lifecycle: string, contentHash: string, contentVersion: number}} question
 * @param {{result: string, contentHash: string, contentVersion?: number} | null} latestValidation
 * @returns {boolean}
 */
export function isEligible(question, latestValidation) {
  if (question.lifecycle !== 'active') return false;
  if (latestValidation === null || latestValidation.result !== 'pass') return false;
  if (latestValidation.contentHash !== question.contentHash) return false;
  return latestValidation.contentVersion === undefined || latestValidation.contentVersion === question.contentVersion;
}

/**
 * The lifecycles a legacy row may be activated from (§3.3). `active` is refused (nothing to do);
 * `archived` and `rejected` are refused (terminal).
 * @param {string} lifecycle
 * @returns {boolean}
 */
export function isActivatable(lifecycle) {
  return ['draft', 'ai_validated', 'human_reviewed', 'quarantined'].includes(lifecycle);
}
