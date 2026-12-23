/**
 * Generation-jobs domain (GENERATION_JOBS §2–§5, QUESTION_GENERATION §5–§7).
 *
 * Pure decisions live here — batch sizing, status aggregation, the report shape
 * and the restart inspection — so they are testable without a database. The
 * runner in `repositories/generation-job.js` performs the writes they describe.
 *
 * The batch is the atomic unit (§4): one row, all of its drafts or none.
 */

import { deriveSlot, summarizeReviewedJob } from './generation-pipeline.js';

/** The closed job status set (GENERATION_JOBS §2; DATABASE_SCHEMA C-18). */
export const JOB_STATUSES = Object.freeze(['queued', 'running', 'completed', 'failed', 'interrupted']);

/** The closed batch status set (DATABASE_SCHEMA C-19). */
export const BATCH_STATUSES = Object.freeze(['completed', 'failed', 'interrupted']);

/** The runner's bookkeeping lines appended to a batch's `rawResponseRef`; they are counts, not provider text. */
export const COUNTS_MARKER = /\n\[counts: (?:failed|success)=\d+\]|\n\[rejected: [^\]]*\]|\n\[unparsed: \d+\]/g;

/**
 * Questions per provider call. PRD §12 fixes only the review budget
 * ("≤ 60 s median per AI question"); it does not state a number of calls per
 * review unit. A batch of 5 bounds one review sitting to about five minutes and
 * keeps a failed call from costing a long generation. NOT a canonical value —
 * see the open question in the D4 report.
 */
export const QUESTIONS_PER_BATCH = 5;

/**
 * Smallest context window that can hold one question plus the template. A model
 * whose `maxContext` is detected but below this cannot be used for `question`.
 */
export const MIN_CONTEXT_FOR_ONE_QUESTION = 2000;

/**
 * Split a requested count into batch sizes. A detected `maxContextTokens` below
 * what the full batch needs halves the batch; it never truncates a prompt (§3).
 *
 * @param {{count: number, maxContext: number | null}} options
 * @returns {number[]} sizes, summing to `count`
 */
export function planBatches({ count, maxContext }) {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('count must be a positive integer.');
  let perBatch = QUESTIONS_PER_BATCH;
  // `null` = no probed context size: plan at the default batch size. Whether an
  // unprobed model may be used at all is an open question, not decided here.
  while (maxContext !== null && maxContext < perBatch * MIN_CONTEXT_FOR_ONE_QUESTION && perBatch > 1) {
    perBatch = Math.max(1, Math.floor(perBatch / 2));
  }
  /** @type {number[]} */
  const sizes = [];
  for (let left = count; left > 0; left -= perBatch) sizes.push(Math.min(perBatch, left));
  return sizes;
}

/**
 * A job's status once no caller is working on it, and its counters, from its
 * batches. `partial` is true iff some batch failed or was interrupted and the
 * job still produced questions (§3). `produced` counts stored questions; `created`
 * counts every candidate the provider returned in a completed batch (produced,
 * rejected and unparsed alike); `rejected` counts candidates the validation refused;
 * `failed` counts the questions the provider never delivered — the full size of a
 * failed or interrupted batch, or the shortfall when a success returned too few.
 *
 * @param {{status: string, produced: number, rejected?: number, requested?: number | null}[]} batches
 * @returns {{status: 'completed'|'failed', produced: number, created: number, rejected: number, failed: number, partial: boolean}}
 */
export function aggregateJob(batches) {
  const produced = batches.reduce((sum, batch) => sum + batch.produced, 0);
  const rejected = batches.reduce((sum, batch) => sum + (batch.rejected ?? 0), 0);
  const failed = batches.reduce((sum, batch) => {
    if (batch.status === 'failed' || batch.status === 'interrupted') return sum + (batch.requested ?? 0);
    if (batch.status === 'completed' && batch.requested != null) return sum + Math.max(0, batch.requested - batch.produced);
    return sum;
  }, 0);
  const created = batches.reduce(
    (sum, batch) => sum + (batch.status === 'completed' ? batch.produced + (batch.rejected ?? 0) : 0),
    0,
  );
  const succeeded = batches.filter((batch) => batch.status === 'completed').length;
  return {
    status: succeeded === 0 ? 'failed' : 'completed',
    produced,
    created,
    rejected,
    failed,
    partial: failed > 0 && produced > 0,
  };
}

/**
 * The `JobReport` of §3 — the only job shape the API returns. No token, cost or
 * rate field exists (AI_PROVIDER_ARCHITECTURE §9). The four counts are canonical
 * (QUESTION_GENERATION §4, AUD-95): `produced` stored, `rejected` read and refused,
 * `failed` batches unprocessable, `unparsed` candidates not identifiable as a question.
 *
 * @param {object} job a `generation_job` row
 * @param {(object | null)[]} batches its `generation_batch` rows
 * @param {{questionId: string, stem: string, lifecycle: string}[]} questions the stored questions
 * @returns {object}
 */
export function toJobReport(job, batches, questions) {
  /** @type {Record<string, number>} */
  const failedByCategory = {};
  for (const batch of batches) {
    if (batch && batch.failureCategory) {
      failedByCategory[batch.failureCategory] = (failedByCategory[batch.failureCategory] ?? 0) + 1;
    }
  }
  const live = batches.filter((batch) => batch !== null);
  const unparsed = live.reduce((sum, batch) => {
    const ref = /** @type {{rawResponseRef: string | null, draftQuestionIds: string}} */ (batch).rawResponseRef ?? '';
    const match = /\[unparsed: (\d+)\]/.exec(ref);
    return sum + (match === null ? 0 : Number(match[1]));
  }, 0);
  return {
    jobId: job.id,
    status: job.status,
    requested: job.count,
    produced: job.producedCount,
    created: job.createdCount ?? job.producedCount,
    rejected: job.rejectedCount ?? 0,
    // `queued` and `running` have not failed: their not-yet-delivered candidates are still expected.
    failed: job.status === 'queued' || job.status === 'running' ? 0 : job.failedCount ?? 0,
    unparsed,
    partial: job.partial === 1,
    failureCategories: failedByCategory,
    batches: live.map((batch) => {
      const row = /** @type {{id: string, status: string, draftQuestionIds: string, rawResponseRef: string | null, failureCategory: string | null}} */ (batch);
      const match = /\[rejected: ([^\]]*)\]/.exec(row.rawResponseRef ?? '');
      const unparsedMatch = /\[unparsed: (\d+)\]/.exec(row.rawResponseRef ?? '');
      return {
        batchId: row.id,
        status: row.status,
        produced: JSON.parse(row.draftQuestionIds).length,
        rejected: match === null || match[1].trim() === '' ? 0 : match[1].split(',').length,
        unparsed: unparsedMatch === null ? 0 : Number(unparsedMatch[1]),
        // The provider text the batch stored, with the runner's counting lines removed: they are bookkeeping,
        // and the counts above already say what they said.
        rawResponseRef: String(row.rawResponseRef ?? '').replace(COUNTS_MARKER, ''),
        failureCategory: row.failureCategory ?? undefined,
      };
    }),
    questions,
  };
}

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
 * The restart decision of §5 for one leftover job.
 *
 * - `queued` — nothing was sent: resume normally.
 * - `running` — drop the unsent batches (`drop`), mark the sent-but-unanswered
 *   one `interrupted`. A running job always has at most one batch in flight, so
 *   the job becomes `interrupted`; batches already resolved keep their rows and
 *   their drafts (`keep`).
 * - `completed` / `failed` / `interrupted` — untouched.
 *
 * Never resumes a sent request: a provider request is not resumable mid-flight.
 *
 * @param {{id: string, status: string}} job
 * @param {{id: string, status: 'queued'|'sent'|'committed', failureCategory?: string | null}[]} batches
 * @returns {{action: 'none'} | {action: 'resume'} | {action: 'interrupt', markBatches: string[], dropBatches: string[]}}
 */
export function restartDecision(job, batches) {
  if (job.status === 'completed' || job.status === 'failed' || job.status === 'interrupted') return { action: 'none' };
  if (job.status === 'queued') return { action: 'resume' };
  return {
    action: 'interrupt',
    markBatches: batches.filter((batch) => batch.status === 'sent').map((batch) => batch.id),
    dropBatches: batches.filter((batch) => batch.status === 'queued').map((batch) => batch.id),
  };
}

/**
 * Whether a job may be retried: `interrupted` or `failed` only (§2: no terminal
 * failure without a retry action; no retry of a finished or running job).
 * @param {string} status
 * @returns {boolean}
 */
export function isRetryable(status) {
  return status === 'interrupted' || status === 'failed';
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
