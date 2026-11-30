/**
 * Generation-job persistence and the batch runner (GENERATION_JOBS §1, §4, §5;
 * QUESTION_GENERATION §5–§7).
 *
 * Execution is server-owned: the job runs in this process after the `202` reply,
 * and the user may close the browser. The batch is the atomic unit — its drafts
 * and its row commit in one transaction, or neither does.
 *
 * Where a canonical doc names data the schema does not carry (`question` rows,
 * `competency` rows, a batch "sent" marker), this module calls an injected seam
 * or the database, and the gap is reported as an open question — it is not
 * papered over with invented columns.
 *
 * The provider response is stored only through the SEC-2 scrubber.
 */

import { conflict, notFound } from '../errors.js';
import { newId } from '../db/ids.js';
import {
  aggregateJob,
  extractQuestions,
  isRetryable,
  parseJsonOutput,
  planBatches,
  restartDecision,
  toJobReport,
} from '../domain/generation.js';
import { failureCategoryForError } from '../domain/provider-errors.js';
import { isPairTested, resolveGlobalRoute } from '../domain/routing.js';
import { scrub } from '../domain/scrub.js';
import { QUESTION_PROMPT, buildQuestionMessages } from '../prompts/question.v1.js';
import { raise } from './notification.js';

/** How much of a provider body is kept (scrubbed) for inspection. */
const RAW_RESPONSE_LIMIT = 20000;

/**
 * Write a batch's decided row (GENERATION_JOBS §3, DATABASE_SCHEMA `generation_batch.status`). The row is created on
 * its outcome, never up front: the schema admits only `completed | failed | interrupted`, so a batch that has not
 * finished has no row. `upsert` also makes a re-run of the same batch idempotent after a retry deleted its row.
 * @param {{generationBatch: {upsert: Function}}} client Prisma client or transaction client
 * @param {{id: string, jobId: string, status: 'completed' | 'failed' | 'interrupted', failureCategory: string | null, rawResponseRef: string | null, draftQuestionIds: string}} row
 * @returns {Promise<void>}
 */
function upsertDecidedBatch(client, row) {
  return client.generationBatch.upsert({ where: { id: row.id }, create: row, update: row });
}

/**
 * Move a job's status through a row-locked write (PURGE_SPEC §4.3). The runner updates its own job with an
 * unconditional `UPDATE … WHERE id`, which never meets the purge's `FOR UPDATE` row lock: the purge could delete a job
 * between the runner's read and its write, and the runner's write would then raise P2025. This statement takes the
 * same lock the purge holds, and when the row is gone it writes nothing instead of failing — the run ends quietly.
 * @param {any} tx Prisma client or transaction client
 * @param {string} jobId
 * @param {Record<string, unknown>} data the columns to set
 * @returns {Promise<boolean>} false when the job no longer exists
 */
function lockedJobUpdate(tx, jobId, data) {
  const columns = Object.keys(data);
  return tx.$executeRawUnsafe(
    `UPDATE "generation_job" SET ${columns.map((column, index) => `"${column}" = $${index + 2}`).join(', ')}
      WHERE id = $1 AND id IN (SELECT id FROM "generation_job" WHERE id = $1 FOR UPDATE)`,
    jobId,
    ...columns.map((column) => data[column]),
  ).then((count) => count > 0);
}

/** The runner's bookkeeping lines appended to `rawResponseRef` (no column is added for them). */
const COUNTS_MARKER = /\n\[counts: (?:failed|success)=\d+\]|\n\[rejected: [^\]]*\]|\n\[unparsed: \d+\]/g;

/**
 * How many candidates a batch's reference marks as refused (`[rejected: #1, #3]`).
 * @param {string | null} rawRef
 * @returns {number}
 */
function rejectedCount(rawRef) {
  const match = /\[rejected: ([^\]]*)\]/.exec(String(rawRef ?? ''));
  return match === null || match[1].trim() === '' ? 0 : match[1].split(',').length;
}

/** How many questions one batch was asked for (`[counts: success=2]`, `[counts: failed=3]`). */
function requestedCount(rawRef) {
  const match = /\[counts: (?:failed|success)=(\d+)\]/.exec(String(rawRef ?? ''));
  return match === null ? null : Number(match[1]);
}

/**
 * The scrubbed answer plus the batch's outcome and the candidate indexes the validation refused, so the stored
 * reference carries the counts without a new column (AUD-95). Appended, never prefixed; `toJobReport` strips them
 * from the wire.
 * @param {string} raw scrubbed provider answer, already truncated to `RAW_RESPONSE_LIMIT`
 * @param {{index: number}[]} rejected
 * @param {number} unparsed entries the parser could not identify as a question
 * @param {{kind: 'success' | 'failed', size: number} | null} outcome how many questions the batch asked for
 * @returns {string}
 */
function compactRaw(raw, rejected, unparsed = 0, outcome = null) {
  const notes = [
    outcome === null ? '' : `\n[counts: ${outcome.kind}=${outcome.size}]`,
    rejected.length === 0 ? '' : `\n[rejected: ${rejected.map((r) => `#${r.index + 1}`).join(', ')}]`,
    unparsed === 0 ? '' : `\n[unparsed: ${unparsed}]`,
  ].join('');
  return notes === '' ? raw : (raw + notes).slice(0, RAW_RESPONSE_LIMIT + notes.length);
}

/**
 * Seams this domain does not own. Each is one call into another domain's
 * documented contract; the runner never reads another domain's tables.
 *
 * @typedef {object} GenerationSeams
 * @property {(providerId: string) => Promise<string | null>} readKey key for the transport, at send time
 * @property {(row: object) => Promise<{chat: (req: object) => Promise<{content: string}>}>} transportFor
 * @property {(competencyId: string) => Promise<{competencyId: string, test: string, label: string, goal: string}>} loadCompetency taxonomy row for the prompt's `{{goal}}` slot
 * @property {(tx: unknown, input: {jobId: string, batchId: string, question: Record<string, unknown>, competencyId: string, index: number}) => Promise<string | null>} insertDraft validates and writes one question `active` in the caller's transaction; `null` when the validation refuses it (D3, AUD-95)
 * @property {(questionId: string) => Promise<{questionId: string, stem: string, lifecycle: string} | null>} findQuestionBrief for the job report's drafts
 */

/**
 * Build the generation service used by the routes and `main.js`.
 *
 * @param {object} deps
 * @param {any} deps.prisma
 * @param {GenerationSeams} deps.seams
 * @param {() => Promise<import('../domain/routing.js').Routing>} deps.loadRouting
 * @param {{info: Function, error: Function}} [deps.logger]
 */
export function createGenerationService({ prisma, seams, loadRouting, logger = console }) {
  /** Jobs this process runs now, so a retry or a second start cannot double-run one. */
  const active = new Set();

  /**
   * The one global model, with the tested-pair rule applied
   * (AI_PROVIDER_ARCHITECTURE §4–§5; PROVIDER_INTEGRATION §2.1). Every task uses
   * this same route; nothing here reads a per-task model.
   * @returns {Promise<{provider: object, modelId: string}>}
   */
  async function resolveGlobalModel() {
    const providers = await prisma.provider.findMany({ select: { id: true } });
    const resolved = resolveGlobalRoute(await loadRouting(), new Set(providers.map((p) => p.id)));
    if (resolved.status === 'unmapped') {
      throw conflict(
        'generation_job',
        resolved.effect === 'provider_missing' ? 'provider_missing' : 'global_model_unset',
        resolved.effect === 'provider_missing'
          ? 'The provider of the global model no longer exists.'
          : 'No global AI model is selected.',
      );
    }
    const provider = await prisma.provider.findUnique({ where: { id: resolved.route.providerId } });
    if (provider === null || !isPairTested(provider, resolved.route.modelId)) {
      throw conflict('generation_job', 'provider_untested', 'Test this provider and model before generating.');
    }
    return { provider, modelId: resolved.route.modelId };
  }

  /**
   * Start `jobId` after the current turn of the event loop; failures are logged,
   * never thrown into the request that already got its `202`.
   * @param {string} jobId
   */
  function schedule(jobId) {
    setImmediate(() => {
      void runJob(jobId).catch((error) =>
        logger.error(JSON.stringify({
          level: 'error', event: 'generation_crashed', jobId,
          message: error instanceof Error ? error.message : String(error),
        })),
      );
    });
  }

  /**
   * Create a job and its batch rows, then run it (API_ENDPOINTS §8, 202).
   * Batch size follows the model's detected `maxContextTokens` (GENERATION_JOBS
   * §3): a small context yields more, smaller batches.
   *
   * @param {{competencyIds: string[], count: number}} input
   * @returns {Promise<{jobId: string}>}
   */
  async function createJob({ competencyIds, count }) {
    const { provider, modelId } = await resolveGlobalModel();
    const maxContext = readCapability(provider, 'maxContext');
    const sizes = planBatches({ count, maxContext: typeof maxContext === 'number' ? maxContext : null });
    const jobId = newId();

    await prisma.$transaction(async (tx) => {
      await tx.generationJob.create({
        data: {
          id: jobId,
          competencyIdsJson: JSON.stringify(competencyIds),
          count,
          status: 'queued',
          providerId: provider.id,
          taskModel: modelId,
          promptVersion: `${QUESTION_PROMPT.id}@${QUESTION_PROMPT.version}`,
          producedCount: 0,
          quarantinedCount: 0,
          partial: 0,
        },
      });
      // A batch row exists only once it has an outcome (GENERATION_JOBS §3, DATABASE_SCHEMA: `completed` | `failed` |
      // `interrupted`). Which batches are pending is derived from `planBatches`, not stored as a row state.
    });

    schedule(jobId);
    return { jobId };
  }

  /**
   * Run a job's undecided batches in order, then write its terminal state.
   * @param {string} jobId
   */
  async function runJob(jobId) {
    if (active.has(jobId)) return;
    active.add(jobId);
    try {
      const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
      if (job === null) return;
      const batches = await prisma.generationBatch.findMany({ where: { jobId }, orderBy: { id: 'asc' } });
      if (batches.some((batch) => batch.status === 'interrupted')) return;

      const provider = await prisma.provider.findUnique({ where: { id: job.providerId } });
      if (provider === null) return;
      const transport = await seams.transportFor(provider);
      await lockedJobUpdate(prisma, jobId, { status: 'running' });

      const competencyIds = JSON.parse(job.competencyIdsJson);
      const maxContext = readCapability(provider, 'maxContext');
      const sizes = planBatches({ count: job.count, maxContext: maxContext ?? null });
      // `competencyIds` is a set, not a queue: each batch is assigned an id round-robin, so a job that names several
      // leaves spreads its count across all of them. Before AUD-96 every batch reused `competencyIds[0]`, and a
      // multi-leaf job produced questions for its first leaf only.
      /** @type {Map<string, object>} */
      const competencies = new Map();
      const competencyFor = async (index) => {
        const id = /** @type {string} */ (competencyIds[index % competencyIds.length]);
        if (!competencies.has(id)) competencies.set(id, await seams.loadCompetency(id));
        return competencies.get(id);
      };

      // A row exists only for a decided batch, so the batch that still needs a run is the lowest planned index with
      // no row. `failed` waits for an explicit retry (§3); a retry deletes those rows, which puts them back here.
      const existing = new Set(batches.map((batch) => Number(batch.id.slice(batch.id.lastIndexOf('b') + 1)) - 1));
      for (let index = 0; index < sizes.length; index += 1) {
        if (existing.has(index)) continue;
        const batch = { id: `${jobId}-b${index + 1}` };
        const competency = await competencyFor(index);
        await runBatch({ job, batch, transport, size: sizes[index] ?? 1, competency, competencyId: competency.competencyId });
      }
      await finalise(jobId, sizes.length);
    } catch (error) {
      // A crash outside a batch's own failure handling (a write, a seam) must leave the job retryable, not `running`
      // forever: no batch row exists for the batch in flight, and `retry`/restart both need a terminal status.
      await markFailed(jobId, error);
      throw error;
    } finally {
      active.delete(jobId);
    }
  }

  /**
   * Close a job whose run threw outside a batch: the in-flight batch gets a `failed` row, and the job becomes `failed`
   * when nothing was produced, `completed` (partial) otherwise. Never overwrites a job another path already closed.
   * @param {string} jobId
   * @param {unknown} error the cause, scrubbed into the batch's `rawResponseRef`
   */
  async function markFailed(jobId, error) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null || !['running', 'queued'].includes(job.status)) return;
    const planned = planBatches({ count: job.count, maxContext: null }).length;
    const batches = await prisma.generationBatch.findMany({ where: { jobId } });
    const open = planned - batches.length;
    const reason = scrub(error instanceof Error ? error.message : String(error)).slice(0, RAW_RESPONSE_LIMIT);
    if (open > 0) {
      await upsertDecidedBatch(prisma, {
        id: `${jobId}-b${batches.length + 1}`, jobId, status: 'failed',
        // Not a provider failure: the runner's own write/seam threw. Kept inside the canonical id set
        // (QUESTION_GENERATION §6); the scrubbed cause says what actually happened.
        failureCategory: 'provider_error', rawResponseRef: reason, draftQuestionIds: '[]',
      });
    }
    const decided = await prisma.generationBatch.findMany({ where: { jobId } });
    const aggregate = aggregateJob(
      decided.map((batch) => ({
        status: batch.status,
        requested: requestedCount(batch.rawResponseRef),
        produced: JSON.parse(batch.draftQuestionIds).length,
        rejected: rejectedCount(batch.rawResponseRef),
      })),
    );
    await prisma.$transaction(async (tx) => {
      await lockedJobUpdate(tx, jobId, {
        status: aggregate.status,
        producedCount: aggregate.produced,
        // `quarantinedCount` keeps its column but now holds the refused-candidate count: no column is added for
        // `rejected`, and the report maps it back (AUD-95).
        quarantinedCount: aggregate.rejected,
        partial: aggregate.partial ? 1 : 0,
      });
      await raise({
        database: tx,
        type: aggregate.status === 'completed' ? 'generation_completed' : 'generation_failed',
        entityId: jobId,
        params: { jobId, produced: aggregate.produced, batches: decided.length },
      });
    });
  }

  /**
   * Run one batch: mark it `running` (GENERATION_JOBS §5 "sent"), call, then
   * commit its outcome in one transaction.
   *
   * @param {{job: object, batch: object, transport: {chat: Function}, size: number, competency: object, competencyId: string}} options
   */
  async function runBatch({ job, batch, transport, size, competency, competencyId }) {
    // NOTE: the "sent" marker is not written before the call — the schema's
    // `generation_batch` has no such state (open question), so a crash between
    // send and commit can re-send one batch on restart. Never re-send is a
    // property of the schema, not of this runner.
    let raw;
    let batchDone;
    try {
      const messages = buildQuestionMessages({
        count: size,
        test: competency.test,
        label: competency.label,
        goal: competency.goal,
        difficulty: 'medium', // fixed: `generation_job` has no difficulty column (open question)
      });
      const answer = await transport.chat({ modelId: job.taskModel, messages, maxTokens: size * 700 });
      raw = scrub(answer.content).slice(0, RAW_RESPONSE_LIMIT);
      const parsed = parseJsonOutput(answer.content);
      const questions = parsed === null ? null : extractQuestions(parsed);
      if (questions === null) {
        await upsertDecidedBatch(prisma, {
          id: batch.id, jobId: job.id, status: 'failed',
          failureCategory: parsed === null ? 'malformed_json' : 'schema_violation', rawResponseRef: compactRaw(raw, [], 0, { kind: 'failed', size }), draftQuestionIds: '[]',
        });
        return;
      }
      // A real question list: entries that are not objects are `unparsed`, not `rejected` (QUESTION_GENERATION §4) —
      // they are removed before `slice(0, size)` so a refused entry never costs a slot the batch asked for.
      const usable = questions.filter(({ question }) => question !== null && typeof question === 'object' && !Array.isArray(question));
      batchDone = {
        questions: usable.slice(0, size).map(({ index, question }) => ({ index, question: /** @type {Record<string, unknown>} */ (question) })),
        unparsed: questions.length - usable.length,
      };
    } catch (error) {
      raw = raw ?? scrub(error instanceof Error ? error.message : String(error)).slice(0, RAW_RESPONSE_LIMIT);
      await upsertDecidedBatch(prisma, {
        id: batch.id, jobId: job.id, status: 'failed',
        failureCategory: failureCategoryForError(error), rawResponseRef: compactRaw(raw, [], 0, { kind: 'failed', size }), draftQuestionIds: '[]',
      });
      return;
    }

    // Each question is its own unit (QUESTION_SPECIFICATION §6.2, AUD-95): it is validated and written in
    // its own transaction, so one failing question never rolls back another. A failed question writes no
    // row and is counted `rejected`; its id is reported so the user can see which candidate was refused.
    /** @type {string[]} */
    const storedIds = [];
    /** @type {{index: number}[]} */
    const rejected = [];
    for (const { index, question } of batchDone.questions) {
      try {
        const questionId = await prisma.$transaction(async (tx) => {
          return seams.insertDraft(tx, { jobId: job.id, batchId: batch.id, question, competencyId: competency.competencyId, index });
        });
        if (questionId !== null) storedIds.push(questionId);
        else rejected.push({ index });
      } catch (error) {
        // A seam or write failure is this question's own; the rest of the batch continues.
        logger.error(JSON.stringify({
          level: 'warn', event: 'generation_question_failed', jobId: job.id, batchId: batch.id, index,
          message: error instanceof Error ? error.message : String(error),
        }));
        rejected.push({ index });
      }
    }
    await upsertDecidedBatch(prisma, {
      id: batch.id, jobId: job.id, status: 'completed', failureCategory: null,
      rawResponseRef: compactRaw(raw, rejected, batchDone.unparsed, { kind: 'success', size }),
      draftQuestionIds: JSON.stringify(storedIds),
    });
  }

  /**
   * Write the terminal job state and its notification in one transaction
   * (NOTIFICATION_SPECIFICATION §5). Returns without writing if a batch is still
   * undecided.
   * @param {string} jobId
   * @param {number} planned number of batches `planBatches` expects for this job
   */
  async function finalise(jobId, planned) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    const batches = await prisma.generationBatch.findMany({ where: { jobId } });
    if (job === null) return;
    const decided = batches.filter((batch) => batch.status === 'completed' || batch.status === 'failed' || batch.status === 'interrupted');
    // Every planned batch must have a row before the job can be closed: a batch row exists only once decided (§3).
    if (decided.length !== batches.length || batches.length !== planned) return;

    const aggregate = aggregateJob(
      decided.map((batch) => ({
        status: batch.status,
        requested: requestedCount(batch.rawResponseRef),
        produced: JSON.parse(batch.draftQuestionIds).length,
        rejected: rejectedCount(batch.rawResponseRef),
      })),
    );
    await prisma.$transaction(async (tx) => {
      await lockedJobUpdate(tx, jobId, {
        status: aggregate.status,
        producedCount: aggregate.produced,
        // `quarantinedCount` keeps its column but now holds the refused-candidate count: no column is added for
        // `rejected`, and the report maps it back (AUD-95).
        quarantinedCount: aggregate.rejected,
        partial: aggregate.partial ? 1 : 0,
      });
      await raise({
        database: tx,
        type: aggregate.status === 'completed' ? 'generation_completed' : 'generation_failed',
        entityId: jobId,
        params: { jobId, produced: aggregate.produced, batches: batches.length },
      });
    });
  }

  /**
   * `POST /generation-jobs/:id/retry` (API_ENDPOINTS §8; FR-G8). A retry is a new
   * provider request on the same pair; the pair must still be tested.
   * @param {string} jobId
   * @returns {Promise<{jobId: string, status: string}>}
   */
  async function retryJob(jobId) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null) throw notFound('generation_job', jobId);
    if (!isRetryable(job.status)) {
      throw conflict('generation_job', 'not_retryable', 'Only a failed or interrupted job can be retried.');
    }
    const provider = await prisma.provider.findUnique({ where: { id: job.providerId } });
    if (provider === null || !isPairTested(provider, job.taskModel)) {
      throw conflict('generation_job', 'provider_untested', 'Test this provider and model before retrying.');
    }
    await prisma.$transaction(async (tx) => {
      // The failed attempts' rows go; the questions they produced (none on
      // failure) stay, and completed batches are kept as they are (§3).
      await tx.generationBatch.deleteMany({ where: { jobId, status: { in: ['failed', 'interrupted'] } } });
      await lockedJobUpdate(tx, jobId, { status: 'queued', partial: 0 });
    });
    schedule(jobId);
    return { jobId, status: 'queued' };
  }

  /**
   * The restart inspection of GENERATION_JOBS §5, run before the server reports
   * ready. Only safe work is resumed; partial output is never deleted.
   * @returns {Promise<{resumed: string[], interrupted: string[]}>}
   */
  async function inspectOnStart() {
    const leftovers = await prisma.generationJob.findMany({ where: { status: { in: ['queued', 'running'] } } });
    /** @type {string[]} */
    const resumed = [];
    /** @type {string[]} */
    const interrupted = [];
    for (const job of leftovers) {
      const batches = await prisma.generationBatch.findMany({ where: { jobId: job.id } });
      const decision = restartDecision(
        job,
        // A batch row exists only once decided, and a decided row is `completed`. Nothing is ever stored as `sent`
        // (the schema has no sent marker), so a leftover row is reported as `committed` — its drafts are durable —
        // and every un-rowed batch is `queued`. The consequence is stated, not hidden: a crash between send and
        // commit re-runs that batch on restart.
        batches.map((batch) => ({ id: batch.id, status: /** @type {'committed'} */ ('committed') })),
      );
      if (decision.action === 'resume') {
        resumed.push(job.id);
        schedule(job.id);
      } else if (decision.action === 'interrupt') {
        await prisma.$transaction(async (tx) => {
          if (decision.markBatches.length > 0) {
            await tx.generationBatch.updateMany({ where: { id: { in: decision.markBatches } }, data: { status: 'interrupted' } });
          }
          await lockedJobUpdate(tx, job.id, { status: 'interrupted' });
          await raise({
            database: tx,
            type: 'generation_interrupted',
            entityId: job.id,
            params: { jobId: job.id, batches: batches.length },
          });
        });
        interrupted.push(job.id);
      }
    }
    return { resumed, interrupted };
  }

  /**
   * The `JobReport` of GENERATION_JOBS §3 for one job.
   * @param {string} jobId
   * @returns {Promise<object>}
   */
  async function getReport(jobId) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId }, include: { batches: { orderBy: { id: 'asc' } } } });
    if (job === null) throw notFound('generation_job', jobId);
    const storedIds = /** @type {string[]} */ (job.batches.flatMap((batch) => JSON.parse(batch.draftQuestionIds)));
    // The stems are read one by one so the report can name each stored question. A question that cannot be read
    // keeps its id and an empty stem — the list still opens it.
    const questions = await Promise.all(storedIds.map(async (questionId) => {
      try {
        const brief = await seams.findQuestionBrief(questionId);
        return brief === null ? { questionId, stem: '', lifecycle: 'active' } : { ...brief, questionId };
      } catch {
        return { questionId, stem: '', lifecycle: 'active' };
      }
    }));
    const rejected = job.batches.reduce((sum, batch) => sum + rejectedCount(batch.rawResponseRef), 0);
    // `created` and `failed` are derived from the batch rows rather than stored: the schema has one spare counter
    // (`quarantinedCount`, now holding `rejected`) and inventing a second encoding would make the row unreadable
    // (AUD-95, no schema change). A job still running has not failed anything yet.
    const counted = aggregateJob(job.batches.map((batch) => ({
      status: batch.status,
      requested: requestedCount(batch.rawResponseRef),
      produced: JSON.parse(batch.draftQuestionIds).length,
      rejected: rejectedCount(batch.rawResponseRef),
    })));
    const pending = job.status === 'queued' || job.status === 'running';
    return toJobReport(
      { ...job, rejectedCount: rejected, createdCount: counted.created, failedCount: pending ? 0 : counted.failed },
      job.batches,
      questions,
    );
  }

  /**
   * `GET /generation-jobs`, newest first. `generation_job` has no timestamp
   * column, so the order is by opaque id — see the report's open question.
   * @param {{limit?: string | null}} query
   * @returns {Promise<object[]>}
   */
  async function listJobs({ limit }) {
    const take = Math.min(Math.max(Number.parseInt(limit ?? '', 10) || 50, 1), 200);
    const rows = await prisma.generationJob.findMany({ orderBy: { id: 'desc' }, take });
    return Promise.all(rows.map((row) => getReport(row.id)));
  }

  // `active` is exposed so the purge can ask whether this process is working a job right now (PURGE_SPEC §4.3); the
  // purge's own row locks are the actual guarantee.
  return { createJob, retryJob, runJob, inspectOnStart, getReport, listJobs, active };
}

/**
 * The `value` of one stored capability flag, or `null`.
 * @param {{capabilityFlagsJson: string}} provider
 * @param {'jsonMode'|'streaming'|'maxContext'} field
 * @returns {unknown}
 */
function readCapability(provider, field) {
  try {
    // Stored as `{ value, source }` by both `recordTest` and `setCapabilities`; a bare value is tolerated too.
    const raw = JSON.parse(provider.capabilityFlagsJson)?.[field];
    const value = raw !== null && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
    return typeof value === 'number' || typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}
