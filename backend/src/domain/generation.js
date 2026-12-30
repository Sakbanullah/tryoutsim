/**
 * Generation-jobs domain (GENERATION_JOBS §2–§5, QUESTION_GENERATION §5–§7).
 *
 * Pure decisions live here — the `reviewed_v1` report shape and output parsing —
 * so they are testable without a database. The runner in
 * `repositories/generation-job.js` performs the writes they describe.
 */

import { deriveSlot, summarizeReviewedJob } from './generation-pipeline.js';

/** The closed job status set (GENERATION_JOBS §2; DATABASE_SCHEMA C-18). */
export const JOB_STATUSES = Object.freeze(['queued', 'running', 'completed', 'failed', 'interrupted']);

/**
 * The reviewer's actionable text from a stored `reviewJson`, bounded so a report
 * cannot grow with provider prose. The whole object is never returned.
 * @param {string | null | undefined} reviewJson
 * @returns {string | null}
 */
function reviewFeedback(reviewJson) {
  if (typeof reviewJson !== 'string' || reviewJson.trim() === '') return null;
  try {
    const parsed = /** @type {{instructions?: unknown, issues?: unknown}} */ (JSON.parse(reviewJson));
    if (Array.isArray(parsed.instructions) && parsed.instructions.length > 0) {
      return parsed.instructions.map(String).join(' | ').slice(0, 1000);
    }
    if (Array.isArray(parsed.issues) && parsed.issues.length > 0) {
      return parsed.issues
        .map((issue) => (issue !== null && typeof issue === 'object' && 'detail' in issue ? String(issue.detail) : String(issue)))
        .join(' | ')
        .slice(0, 1000);
    }
  } catch {
    // Not JSON: the reviewer's raw text is still the feedback the user needs.
  }
  return reviewJson.slice(0, 1000);
}

/**
 * The report of a `reviewed_v1` job (GENERATION_JOBS §3 for the new workflow).
 *
 * Counts come from the append-only event log through `summarizeReviewedJob`; the
 * per-slot view comes from `deriveSlot`. `unparsed` is the number of candidates
 * the parser could not identify as a question (a `failed` attempt whose category
 * is `malformed_json`/`schema_violation`), which is also counted in `failed` —
 * the canonical counts are not mutually exclusive per event.
 *
 * @param {object} job a `generation_job` row with `workflowVersion`
 * @param {object[]} slots the planned slots, replacements included
 * @param {object[]} events every `generation_attempt` row of the job
 * @returns {object}
 */
export function toReviewedJobReport(job, slots, events) {
  const summary = summarizeReviewedJob({ requested: job.count, slots, events });
  /** @type {Record<string, number>} */
  const failureCategories = {};
  for (const event of events) {
    if (event.failureCategory) failureCategories[event.failureCategory] = (failureCategories[event.failureCategory] ?? 0) + 1;
  }
  const unparsed = events.filter((event) =>
    event.kind === 'failed' && (event.failureCategory === 'malformed_json' || event.failureCategory === 'schema_violation')).length;
  /** @type {Map<number, object[]>} */
  const bySlot = new Map();
  for (const event of events) {
    const group = bySlot.get(event.slotIndex) ?? [];
    group.push(event);
    bySlot.set(event.slotIndex, group);
  }
  return {
    jobId: job.id,
    workflowVersion: job.workflowVersion,
    status: job.status,
    requested: summary.requested,
    created: summary.created,
    approved: summary.approved,
    produced: summary.produced,
    rejected: summary.rejected,
    failed: summary.failed,
    unparsed,
    regenerationAttempts: summary.regenerationAttempts,
    partial: summary.partial,
    failureCategories,
    byAgent: summary.byAgent,
    byCompetency: summary.byCompetency,
    byDifficulty: summary.byDifficulty,
    slots: slots.map((slot) => {
      const group = bySlot.get(slot.slotIndex) ?? [];
      const derived = deriveSlot(group);
      const latest = derived.latest;
      // The decision that matters for this slot's state is the latest attempt's review.
      const reviewed = [...group]
        .filter((event) => event.kind === 'reviewed' && event.attemptNo === derived.attemptNo)
        .sort((a, b) => a.attemptNo - b.attemptNo)[0];
      const stored = group.find((event) => event.kind === 'stored');
      return {
        slotIndex: slot.slotIndex,
        agent: slot.agent,
        competencyId: slot.competencyId,
        difficulty: slot.difficulty,
        status: derived.status,
        attempts: group.reduce((max, event) => Math.max(max, event.attemptNo), 0),
        questionId: stored?.questionId ?? null,
        replacesSlotIndex: slot.replacesSlotIndex ?? null,
        lastDecision: reviewed?.decision ?? latest?.decision ?? null,
        lastFeedback: reviewFeedback(reviewed?.reviewJson ?? null),
      };
    }),
  };
}

/**
 * Parse the JSON array bodies the generators produce (AI_VALIDATION T layer, the
 * minimal part). Accepts a bare JSON value or one fenced code block (§4 of the
 * prompt spec). Returns `null` when it is not JSON at all — the caller records
 * `malformed_json`; a parsed wrong shape is `schema_violation`.
 *
 * @param {string} content
 * @returns {unknown}
 */
export function parseJsonOutput(content) {
  const text = content.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1] : text;
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

/**
 * Extract the `questions[]` array from a parsed output. Each entry keeps its
 * index so a per-question failure can be reported. An entry that is not an
 * object is kept too: the runner counts it `unparsed` (§4), it is never silently
 * dropped.
 *
 * @param {unknown} parsed
 * @returns {{index: number, question: unknown}[] | null} `null` when the shape is wrong
 */
export function extractQuestions(parsed) {
  const questions = /** @type {{questions?: unknown}} */ (parsed)?.questions;
  if (!Array.isArray(questions)) return null;
  return questions.map((question, index) => ({ index, question }));
}
