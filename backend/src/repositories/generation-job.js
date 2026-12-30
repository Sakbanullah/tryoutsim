/**
 * Generation-job persistence and the `reviewed_v1` runner (GENERATION_JOBS §1, §4, §5;
 * QUESTION_GENERATION §5–§7).
 *
 * Execution is server-owned: the job runs in this process after the `202` reply,
 * and the user may close the browser. One slot's question, validation record and
 * `stored` event commit in one transaction. The provider response is stored only
 * through the SEC-2 scrubber.
 */

import { AppError, conflict, notFound } from '../errors.js';
import { newId, nowIso } from '../db/ids.js';
import {
  extractQuestions,
  parseJsonOutput,
  toReviewedJobReport,
} from '../domain/generation.js';
import {
  MAX_ATTEMPTS,
  REVIEWED_WORKFLOW,
  deriveSlot,
  planSlots,
  replacementSlotFor,
  scoreDifficulty,
  summarizeReviewedJob,
} from '../domain/generation-pipeline.js';
import { candidateHash, contentHash } from '../domain/question-validation.js';
import { failureCategoryForError } from '../domain/provider-errors.js';
import { isPairTested, resolveGlobalRoute } from '../domain/routing.js';
import { scrub } from '../domain/scrub.js';
import { normalizeReviewedCandidate } from '../domain/question-candidate.js';
import { QUESTION_PROMPT as QUESTION_PROMPT_V3, buildQuestionMessages as buildV3QuestionMessages } from '../prompts/question.v3.js';
import { QUESTION_PROMPT as QUESTION_PROMPT_V4, buildQuestionMessages as buildV4QuestionMessages } from '../prompts/question.v4.js';
import { REVIEWER_PROMPT, buildAuditMessages, buildSolverMessages } from '../prompts/reviewer.v1.js';
import { raise } from './notification.js';

/**
 * The generation allowance a single deployment accepts (AUD-14). Chosen for one owner on one machine: five jobs in
 * flight keeps the provider and the pool busy without a queue of unbounded spend, and forty starts a day is well above
 * normal authoring while still capping a runaway loop.
 */
export const JOB_QUOTA = Object.freeze({ MAX_ACTIVE: 5, MAX_PER_DAY: 40 });

/** How much of a provider body is kept (scrubbed) for inspection. */
const RAW_RESPONSE_LIMIT = 20000;

/**
 * Concurrent slots per reviewed job, default sequential. Set
 * `GENERATION_SLOT_CONCURRENCY` for a bounded worker pool when provider latency
 * dominates and the model tolerates concurrent calls. One slot's own attempts
 * stay strictly sequential.
 */
const SLOT_CONCURRENCY = Math.max(1, Number.parseInt(process.env.GENERATION_SLOT_CONCURRENCY ?? '1', 10) || 1);

/**
 * The reviewed prompt a job was created with. New jobs use v4; a job already in
 * flight on v3 keeps v3 so a restart never changes the contract under it.
 * @param {{promptVersion?: string | null}} job
 * @returns {{prompt: {id: string, version: string}, build: Function, contract: 3 | 4}}
 */
function reviewedPrompt(job) {
  const version = String(job.promptVersion ?? '');
  if (version.endsWith(`@${QUESTION_PROMPT_V3.version}`)) {
    return { prompt: QUESTION_PROMPT_V3, build: buildV3QuestionMessages, contract: 3 };
  }
  return { prompt: QUESTION_PROMPT_V4, build: buildV4QuestionMessages, contract: 4 };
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

/**
 * Seams this domain does not own. Each is one call into another domain's
 * documented contract; the runner never reads another domain's tables.
 *
 * @typedef {object} GenerationSeams
 * @property {(providerId: string) => Promise<string | null>} readKey key for the transport, at send time
 * @property {(row: object) => Promise<{chat: (req: object) => Promise<{content: string}>}>} transportFor
 * @property {(competencyId: string) => Promise<{competencyId: string, test: string, label: string, goal: string}>} loadCompetency taxonomy row for the prompt's `{{goal}}` slot
 * @property {(questionIds: string[]) => Promise<Map<string, {questionId: string, stem: string, lifecycle: string}>>} findQuestionBriefs
 *   the job report's drafts in one read
 * @property {(prisma: unknown, input: {question: Record<string, unknown>, competencyId: string, difficulty: string}) => Promise<{ok: boolean, duplicate: boolean, checks: object[]}>} prepareDraft runs the technical validation without writing; the reviewed runner turns a refusal into an event
 * @property {(tx: unknown, input: object) => Promise<{ok: boolean, duplicate?: boolean, checks: object[], questionId?: string}>} storeDraft re-validates and writes question + validation + `stored` event in one transaction
 */

/**
 * Build the generation service used by the routes and `main.js`.
 *
 * @param {object} deps
 * @param {any} deps.prisma
 * @param {GenerationSeams} deps.seams
 * @param {() => Promise<import('../domain/routing.js').Routing>} deps.loadRouting
 */
export function createGenerationService({ prisma, seams, loadRouting, logger = console }) {
  /** Jobs this process runs now, so a retry or a second start cannot double-run one. */
  const active = new Set();
  /** Creation is serialized so the quota read and the insert cannot interleave (AUD-14, single-process target). */
  let createChain = Promise.resolve();
  /** Set by `stopScheduling` on shutdown: a queued callback must not start a job the pool is about to close. */
  let stopping = false;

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
   * The planned original slots of a reviewed job, from the difficulty plan stored
   * at creation time (`difficultyPlanJson`). Deterministic by construction.
   * @param {object} job
   * @returns {object[]}
   */
  function reviewedPlan(job) {
    const competencyIds = /** @type {string[]} */ (JSON.parse(job.competencyIdsJson));
    let plan = {};
    try {
      plan = job.difficultyPlanJson === null || job.difficultyPlanJson === undefined ? {} : JSON.parse(job.difficultyPlanJson);
    } catch {
      plan = {};
    }
    if (plan.difficulty === undefined && plan.difficultyMix === undefined) plan = { difficulty: 'medium' };
    return planSlots({ competencyIds, count: job.count, difficulty: plan.difficulty, difficultyMix: plan.difficultyMix });
  }

  /**
   * Every `generation_attempt` row of a job, in append order.
   * @param {string} jobId
   * @returns {Promise<object[]>}
   */
  function loadAttempts(jobId) {
    return prisma.generationAttempt.findMany({
      where: { jobId },
      orderBy: [{ slotIndex: 'asc' }, { attemptNo: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** The replacement slots already recorded by events (each `replacesSlotIndex` once). */
  function replacementSlots(events) {
    /** @type {Map<number, object>} */
    const slots = new Map();
    for (const event of events) {
      if (event.replacesSlotIndex === null || event.replacesSlotIndex === undefined) continue;
      if (!slots.has(event.slotIndex)) {
        slots.set(event.slotIndex, {
          slotIndex: event.slotIndex,
          competencyId: event.competencyId,
          difficulty: event.difficulty,
          agent: event.agent,
          replacesSlotIndex: event.replacesSlotIndex,
        });
      }
    }
    return [...slots.values()].sort((a, b) => a.slotIndex - b.slotIndex);
  }

  /**
   * Append one event. Events are immutable, so a resume that reaches an event
   * already written returns it instead of creating a duplicate.
   * @param {object} data
   * @param {any} [client]
   * @returns {Promise<object>}
   */
  async function recordAttempt(data, client = prisma) {
    const where = {
      jobId_slotIndex_attemptNo_kind: {
        jobId: data.jobId, slotIndex: data.slotIndex, attemptNo: data.attemptNo, kind: data.kind,
      },
    };
    const existing = await client.generationAttempt.findUnique({ where });
    if (existing !== null) return existing;
    return client.generationAttempt.create({
      data: {
        id: newId(),
        createdAt: nowIso(),
        decision: null,
        candidateJson: null,
        reviewJson: null,
        rawResponseRef: null,
        reviewerRawRef: null,
        solverRawRef: null,
        auditorRawRef: null,
        generatorPromptVersion: null,
        reviewerPromptVersion: null,
        modelId: null,
        questionId: null,
        replacesSlotIndex: null,
        failureCategory: null,
        ...data,
      },
    });
  }

  /** One event for a slot, carrying the slot's planned identity. */
  function writeSlotEvent(job, slot, attemptNo, kind, extra = {}) {
    return recordAttempt({
      jobId: job.id,
      slotIndex: slot.slotIndex,
      attemptNo,
      kind,
      agent: slot.agent,
      competencyId: slot.competencyId,
      difficulty: slot.difficulty,
      replacesSlotIndex: slot.replacesSlotIndex ?? null,
      modelId: job.taskModel,
      ...extra,
    });
  }

  /** The feedback text a regeneration is sent with, from the refused attempt's review. */
  function feedbackOf(event) {
    if (event?.reviewJson) {
      try {
        const parsed = /** @type {{instructions?: unknown, issues?: unknown, checks?: unknown}} */ (JSON.parse(event.reviewJson));
        if (Array.isArray(parsed.instructions) && parsed.instructions.length > 0) return parsed.instructions.map(String);
        if (Array.isArray(parsed.issues) && parsed.issues.length > 0) {
          return parsed.issues.map((issue) =>
            issue !== null && typeof issue === 'object' && 'detail' in issue ? String(issue.detail) : String(issue));
        }
        // A technical refusal carries the validation checks; their ids and messages are the fix list.
        if (Array.isArray(parsed.checks)) {
          return parsed.checks
            .filter((check) => check !== null && typeof check === 'object' && check.passed === false)
            .map((check) => `${check.id}: ${check.message ?? 'failed'}`);
        }
      } catch {
        // A malformed reviewJson is not feedback; the failed category below still names the attempt.
      }
    }
    return event?.failureCategory ? [`Percobaan sebelumnya gagal: ${event.failureCategory}.`] : undefined;
  }

  /** The two hashes duplicate identity uses: exact content and number-stripped scene. */
  function questionHashes(question) {
    const stemAsset = question.assets?.stemAsset ?? question.stemAsset ?? question.stem?.asset;
    const optionAssets = question.assets?.optionAssets ?? question.optionAssets;
    const args = {
      stem: question.stem,
      options: question.options,
      explanation: question.explanation,
      stemAsset,
      optionAssets,
    };
    return { exact: contentHash(args), stripped: candidateHash(args) };
  }

  /**
   * The final cross-agent duplicate check: a candidate equal (exact or with the
   * numbers stripped) to another agent's candidate in the same job is refused
   * before storage, so two generators cannot fill the bank with one scene.
   */
  function crossAgentDuplicate(events, slot, question) {
    let keys;
    try {
      keys = questionHashes(question);
    } catch {
      // The candidate is malformed; technical validation refuses it before storage.
      return false;
    }
    for (const event of events) {
      if (event.kind !== 'generated' || event.agent === slot.agent) continue;
      if (event.candidateJson === null) continue;
      let other;
      try {
        other = JSON.parse(event.candidateJson);
        if (other === null || typeof other !== 'object') continue;
        const otherKeys = questionHashes(other);
        if (otherKeys.exact === keys.exact || otherKeys.stripped === keys.stripped) return true;
      } catch {
        // A malformed candidate from another agent is not evidence of a duplicate.
        continue;
      }
    }
    return false;
  }

  /** A reviewer failure whose category is not a transport category. */
  class ReviewedFailure extends Error {
    constructor(category) {
      super(category);
      this.name = 'ReviewedFailure';
      this.category = category;
    }
  }

  /** The failure category of anything thrown inside a reviewed call. */
  function reviewedCategory(error) {
    if (error instanceof ReviewedFailure) return error.category;
    if (error?.name === 'ProviderFailure') return failureCategoryForError(error);
    return 'reviewer_error';
  }

  /**
   * Generate one candidate for `slot` and append its event. Transport and parse
   * failures become a `failed` event, never a thrown run: the next attempt is
   * decided by `deriveSlot`.
   */
  async function generateCandidate({ job, slot, attemptNo, transport, competency, previous }) {
    let raw = null;
    try {
      const prompt = reviewedPrompt(job);
      const messages = prompt.build({
        count: 1,
        test: competency.test,
        label: competency.label,
        goal: competency.goal,
        difficulty: slot.difficulty,
        feedback: previous?.feedback,
        previousQuestion: previous?.question,
      });
      // No max_tokens cap: reasoning + JSON body varies by question, and a low cap
      // truncated responses before content appeared.
      const answer = await transport.chat({ modelId: job.taskModel, messages });
      raw = scrub(answer.content).slice(0, RAW_RESPONSE_LIMIT);
      const parsed = parseJsonOutput(answer.content);
      const entries = parsed === null ? null : extractQuestions(parsed);
      const candidate = entries
        ?.map((entry) => entry.question)
        .find((question) => question !== null && typeof question === 'object' && !Array.isArray(question));
      if (candidate === undefined) {
        await writeSlotEvent(job, slot, attemptNo, 'failed', {
          failureCategory: parsed === null ? 'malformed_json' : 'schema_violation',
          rawResponseRef: raw,
        });
        return;
      }
      let normalized = candidate;
      if (prompt.contract === 4) {
        const contract = normalizeReviewedCandidate({ candidate, test: competency.test });
        if (!contract.ok) {
          await writeSlotEvent(job, slot, attemptNo, 'failed', {
            failureCategory: 'schema_violation',
            reviewJson: JSON.stringify({
              issues: [{ category: 'other', detail: `Kontrak v4 ditolak: ${contract.reason}.` }],
              instructions: contract.instructions,
            }),
            rawResponseRef: raw,
          });
          return;
        }
        normalized = contract.candidate;
      }
      await writeSlotEvent(job, slot, attemptNo, 'generated', {
        candidateJson: JSON.stringify(normalized),
        rawResponseRef: raw,
        generatorPromptVersion: `${prompt.prompt.id}@${prompt.prompt.version}`,
        modelId: job.taskModel,
      });
    } catch (error) {
      await writeSlotEvent(job, slot, attemptNo, 'failed', {
        failureCategory: failureCategoryForError(error),
        rawResponseRef: raw ?? scrub(error instanceof Error ? error.message : String(error)).slice(0, RAW_RESPONSE_LIMIT),
      });
    }
  }

  /**
   * Solve and audit one generated candidate. The reviewer's own total/band is
   * never trusted: the main process recomputes it from k1/k2/k3 and records
   * `pass` only when the audit passed and the recomputed band is the target.
   */
  async function reviewCandidate({ job, slot, attemptNo, transport, competency }) {
    const events = await loadAttempts(job.id);
    const generated = events
      .filter((event) => event.slotIndex === slot.slotIndex && event.attemptNo === attemptNo && event.kind === 'generated')
      .at(-1);
    let candidate;
    try {
      candidate = JSON.parse(generated?.candidateJson ?? 'null');
    } catch {
      candidate = null;
    }
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
      await writeSlotEvent(job, slot, attemptNo, 'failed', { failureCategory: 'malformed_json' });
      return;
    }
    let solverRaw = null;
    let auditorRaw = null;
    try {
      const solverAnswer = await transport.chat({
        modelId: job.taskModel,
        messages: buildSolverMessages({
          question: candidate,
          test: competency.test,
          competency: { id: competency.competencyId, label: competency.label, goal: competency.goal },
          targetDifficulty: slot.difficulty,
        }),
      });
      solverRaw = scrub(solverAnswer.content).slice(0, RAW_RESPONSE_LIMIT);
      const solver = parseJsonOutput(solverAnswer.content);
      if (solver === null || typeof solver !== 'object' || Array.isArray(solver)) {
        throw new ReviewedFailure('malformed_json');
      }
      const optionKeys = Array.isArray(candidate.options) ? candidate.options.map((option) => option.key) : [];
      if (competency.test === 'TKP') {
        const ranking = solver.tkpRanking;
        if (!Array.isArray(ranking) || ranking.length !== optionKeys.length
          || new Set(ranking).size !== ranking.length || ranking.some((key) => !optionKeys.includes(key))) {
          throw new ReviewedFailure('malformed_json');
        }
      } else if (typeof solver.selectedOption !== 'string' || !optionKeys.includes(solver.selectedOption)) {
        throw new ReviewedFailure('malformed_json');
      }
      let band;
      try {
        band = scoreDifficulty({ k1: solver.k1, k2: solver.k2, k3: solver.k3 });
      } catch {
        throw new ReviewedFailure('reviewer_error');
      }
      const auditAnswer = await transport.chat({
        modelId: job.taskModel,
        messages: buildAuditMessages({
          question: candidate,
          test: competency.test,
          competency: { id: competency.competencyId, label: competency.label, goal: competency.goal },
          targetDifficulty: slot.difficulty,
          solver,
        }),
      });
      auditorRaw = scrub(auditAnswer.content).slice(0, RAW_RESPONSE_LIMIT);
      const audit = parseJsonOutput(auditAnswer.content);
      const decision = typeof audit?.decision === 'string' ? audit.decision.toUpperCase() : null;
      if (decision !== 'PASS' && decision !== 'REJECT') throw new ReviewedFailure('malformed_json');
      if (audit.issues !== undefined && !Array.isArray(audit.issues)) throw new ReviewedFailure('malformed_json');
      if (audit.instructions !== undefined && !Array.isArray(audit.instructions)) throw new ReviewedFailure('malformed_json');
      const issues = Array.isArray(audit.issues) ? audit.issues : [];
      const instructions = Array.isArray(audit.instructions) ? audit.instructions.map(String) : [];
      // Any recorded issue blocks storage; the audit contract reserves PASS for a clean candidate.
      const bandMatches = band.band === slot.difficulty;
      if (!bandMatches) {
        instructions.push(
          `Kesulitan hasil review ${band.total} (${band.band}); target ${slot.difficulty}. `
          + 'Tulis ulang agar band hasil review sama dengan target, tanpa mengubah fakta soal.',
        );
      }
      if (decision === 'REJECT' && instructions.length === 0) {
        instructions.push('Perbaiki seluruh masalah yang tercatat pada review sebelumnya.');
      }
      const pass = decision === 'PASS' && issues.length === 0 && bandMatches;
      await writeSlotEvent(job, slot, attemptNo, 'reviewed', {
        decision: pass ? 'pass' : 'reject',
        reviewJson: JSON.stringify({
          decision,
          band,
          targetDifficulty: slot.difficulty,
          issues,
          instructions,
        }),
        solverRawRef: solverRaw,
        auditorRawRef: auditorRaw,
        reviewerRawRef: auditorRaw,
        reviewerPromptVersion: `${REVIEWER_PROMPT.id}@${REVIEWER_PROMPT.version}`,
      });
    } catch (error) {
      await writeSlotEvent(job, slot, attemptNo, 'failed', {
        failureCategory: reviewedCategory(error),
        rawResponseRef: scrub(`${solverRaw ?? ''}\n${auditorRaw ?? ''}`).slice(0, RAW_RESPONSE_LIMIT),
        solverRawRef: solverRaw,
        auditorRawRef: auditorRaw,
      });
    }
  }

  /**
   * The technical dry-run, final cross-agent duplicate check and transactional
   * store of one reviewer-approved candidate. Refusals are events, never a throw.
   */
  async function finalizeCandidate({ job, slot, attemptNo, competency }) {
    const events = await loadAttempts(job.id);
    const generated = events
      .filter((event) => event.slotIndex === slot.slotIndex && event.attemptNo === attemptNo && event.kind === 'generated')
      .at(-1);
    let candidate;
    try {
      candidate = JSON.parse(generated?.candidateJson ?? 'null');
    } catch {
      candidate = null;
    }
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
      await writeSlotEvent(job, slot, attemptNo, 'failed', { failureCategory: 'malformed_json' });
      return;
    }
    const prompt = reviewedPrompt(job);
    if (crossAgentDuplicate(events, slot, candidate)) {
      await writeSlotEvent(job, slot, attemptNo, 'duplicate', {
        failureCategory: 'duplicate',
        reviewJson: JSON.stringify({ duplicate: 'cross_agent', agent: slot.agent }),
      });
      return;
    }
    const prepared = await seams.prepareDraft(prisma, {
      question: candidate,
      competencyId: competency.competencyId,
      difficulty: slot.difficulty,
    });
    if (prepared.ok !== true) {
      await writeSlotEvent(job, slot, attemptNo, prepared.duplicate ? 'duplicate' : 'technical_reject', {
        failureCategory: prepared.duplicate ? 'duplicate' : 'technical',
        reviewJson: JSON.stringify({ checks: prepared.checks }),
      });
      return;
    }
    const stored = await prisma.$transaction((tx) => seams.storeDraft(tx, {
      jobId: job.id,
      slotIndex: slot.slotIndex,
      attemptNo,
      agent: slot.agent,
      competencyId: competency.competencyId,
      difficulty: slot.difficulty,
      question: candidate,
      promptTemplateId: prompt.prompt.id,
      promptVersion: prompt.prompt.version,
      modelId: job.taskModel,
      replacesSlotIndex: slot.replacesSlotIndex ?? null,
    }));
    if (stored.ok !== true) {
      await writeSlotEvent(job, slot, attemptNo, stored.duplicate ? 'duplicate' : 'technical_reject', {
        failureCategory: stored.duplicate ? 'duplicate' : 'technical',
        reviewJson: JSON.stringify({ checks: stored.checks }),
      });
    }
    // On success `storeDraft` already wrote the `stored` event in its transaction.
  }

  /**
   * Drive one slot to `stored` or `exhausted`, resuming from its own events.
   * The next action is always `deriveSlot`'s: a generated candidate is reviewed,
   * an approved one finalized, a refused one regenerated (until `MAX_ATTEMPTS`).
   */
  async function advanceSlot({ job, slot, transport, competencyFor }) {
    for (let round = 0; round < MAX_ATTEMPTS * 4 + 4; round += 1) {
      const events = (await loadAttempts(job.id)).filter((event) => event.slotIndex === slot.slotIndex);
      const state = deriveSlot(events);
      if (state.status === 'stored') return 'stored';
      if (state.status === 'exhausted') return 'exhausted';
      const competency = await competencyFor(slot.competencyId);
      if (state.needsReview) {
        await reviewCandidate({ job, slot, attemptNo: state.attemptNo, transport, competency });
        continue;
      }
      if (state.needsFinalization) {
        await finalizeCandidate({ job, slot, attemptNo: state.attemptNo, competency });
        continue;
      }
      const attemptNo = state.status === 'empty' ? 1 : state.attemptNo + 1;
      let previous;
      if (state.latest !== null) {
        // Refusal events do not carry the candidate; the attempt's `generated` sibling does.
        const generated = events
          .filter((event) => event.attemptNo === state.attemptNo && event.kind === 'generated')
          .at(-1);
        let question;
        try {
          question = generated?.candidateJson === null || generated?.candidateJson === undefined
            ? undefined
            : JSON.parse(generated.candidateJson);
        } catch {
          question = undefined;
        }
        previous = { feedback: feedbackOf(state.latest), question };
      }
      await generateCandidate({ job, slot, attemptNo, transport, competency, previous });
    }
    // The guard is above the attempt bound; a slot that reaches it is treated as exhausted.
    return 'exhausted';
  }

  /**
   * Run a `reviewed_v1` job: deterministic slot plan, sequential slots, events
   * persisted as they happen, replacements after exhausted originals.
   * @param {object} job
   */
  async function runReviewedJob(job) {
    // Terminal jobs are never re-run; a retried or restarted job is `queued` or `running`.
    if (job.status === 'completed' || job.status === 'failed') return;
    const provider = await prisma.provider.findUnique({ where: { id: job.providerId } });
    if (provider === null) {
      await closeReviewedJob(job.id);
      return;
    }
    const transport = await seams.transportFor(provider);
    await lockedJobUpdate(prisma, job.id, { status: 'running' });
    const originals = reviewedPlan(job);
    const existingEvents = await loadAttempts(job.id);
    /** @type {Map<string, object>} */
    const competencies = new Map();
    const competencyFor = async (competencyId) => {
      if (!competencies.has(competencyId)) competencies.set(competencyId, await seams.loadCompetency(competencyId));
      return competencies.get(competencyId);
    };
    /** @type {object[]} */
    const queue = [...originals, ...replacementSlots(existingEvents)];
    const planned = () => [...originals, ...queue.filter((entry) => entry.replacesSlotIndex !== null && entry.replacesSlotIndex !== undefined)];
    const onExhausted = (slot) => {
      if (slot.replacesSlotIndex !== null && slot.replacesSlotIndex !== undefined) return;
      if (planned().some((entry) => entry.replacesSlotIndex === slot.slotIndex)) return;
      queue.push(replacementSlotFor(planned(), slot.slotIndex));
    };
    const shouldStop = async () => {
      const events = await loadAttempts(job.id);
      return new Set(events.filter((event) => event.kind === 'stored').map((event) => event.slotIndex)).size >= job.count;
    };

    // Bounded worker pool: a shared cursor means no slot is claimed twice, and a
    // new pass picks up replacements appended after a worker drained the queue.
    let nextIndex = 0;
    const worker = async () => {
      for (;;) {
        if (await shouldStop()) return;
        const slot = queue[nextIndex];
        if (slot === undefined) return;
        nextIndex += 1;
        const outcome = await advanceSlot({ job, slot, transport, competencyFor });
        if (outcome === 'exhausted') onExhausted(slot);
      }
    };
    do {
      await Promise.all(Array.from(
        { length: Math.min(SLOT_CONCURRENCY, queue.length - nextIndex) },
        worker,
      ));
    } while (nextIndex < queue.length);
    await closeReviewedJob(job.id);
  }

  /**
   * Write a reviewed job's terminal status and notification from its event log.
   * A job with at least one stored question is `completed` (possibly partial);
   * one with none is `failed`. Partial output is never discarded.
   * @param {string} jobId
   */
  async function closeReviewedJob(jobId) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null) return;
    const events = await loadAttempts(jobId);
    let originals;
    try {
      originals = reviewedPlan(job);
    } catch {
      originals = [];
    }
    const slots = [...originals, ...replacementSlots(events)];
    let summary;
    try {
      summary = summarizeReviewedJob({ requested: job.count, slots, events });
    } catch {
      summary = { produced: events.filter((event) => event.kind === 'stored').length, rejected: 0, failed: 0, partial: false };
    }
    const status = summary.produced > 0 ? 'completed' : 'failed';
    await prisma.$transaction(async (tx) => {
      await lockedJobUpdate(tx, jobId, {
        status,
        producedCount: summary.produced,
        quarantinedCount: summary.rejected,
        partial: summary.partial ? 1 : 0,
      });
      await raise({
        database: tx,
        type: status === 'completed' ? 'generation_completed' : 'generation_failed',
        entityId: jobId,
        params: { jobId, produced: summary.produced, batches: slots.length },
      });
    });
  }

  /**
   * Close a reviewed job whose run threw outside the per-slot handling: the
   * events already written are the partial output, so they are kept and the job
   * becomes retryable (`failed`, or `completed` when something was stored).
   */
  async function markReviewedFailed(jobId) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null || !['running', 'queued'].includes(job.status)) return;
    await closeReviewedJob(jobId);
  }

  /**
   * Whether a reviewed job still has a slot to work: not stored and not an
   * exhausted original that already spent its replacement.
   */
  function reviewedHasWork(job, events) {
    const originals = reviewedPlan(job);
    const replacements = replacementSlots(events);
    const slots = [...originals, ...replacements];
    for (const slot of slots) {
      const state = deriveSlot(events.filter((event) => event.slotIndex === slot.slotIndex));
      if (state.status !== 'stored' && state.status !== 'exhausted') return true;
    }
    return originals.some((slot) => {
      const state = deriveSlot(events.filter((event) => event.slotIndex === slot.slotIndex));
      return state.status === 'exhausted' && !replacements.some((replacement) => replacement.replacesSlotIndex === slot.slotIndex);
    });
  }

  /**
   * Start `jobId` after the current turn of the event loop; failures are logged,
   * never thrown into the request that already got its `202`.
   * @param {string} jobId
   */
  function schedule(jobId) {
    if (stopping) return;
    setImmediate(() => {
      if (stopping) return;
      void runJob(jobId).catch((error) =>
        logger.error(JSON.stringify({
          level: 'error', event: 'generation_crashed', jobId,
          message: error instanceof Error ? error.message : String(error),
        })),
      );
    });
  }

  /**
   * The stated generation allowance (AUD-14): at most five jobs in flight and forty starts per rolling day. Both are
   * counted from rows, so a restart does not reset them, and both answer `429 RATE_LIMITED`.
   * @param {any} tx
   * @param {number} nowMs
   * @returns {Promise<void>}
   */
  async function assertJobQuota(tx, nowMs) {
    const dayAgo = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const [inFlight, today, oldest] = await Promise.all([
      tx.generationJob.count({ where: { status: { in: ['queued', 'running'] } } }),
      tx.generationJob.count({ where: { createdAt: { gte: dayAgo } } }),
      tx.generationJob.findFirst({ where: { createdAt: { gte: dayAgo } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    if (inFlight >= JOB_QUOTA.MAX_ACTIVE) {
      throw new AppError('RATE_LIMITED', `${JOB_QUOTA.MAX_ACTIVE} generation jobs are already queued or running.`, {
        reason: 'active_job_limit',
        retryAfterMs: 5_000,
      });
    }
    if (today >= JOB_QUOTA.MAX_PER_DAY) {
      const oldestStart = oldest === null ? nowMs : Date.parse(oldest.createdAt);
      throw new AppError('RATE_LIMITED', `The daily generation allowance of ${JOB_QUOTA.MAX_PER_DAY} jobs is spent.`, {
        reason: 'daily_job_limit',
        retryAfterMs: Math.max(1_000, oldestStart + 24 * 60 * 60 * 1000 - nowMs),
      });
    }
  }

  /**
   * Create a job behind the allowance check, one creation at a time in this process.
   * @param {object} input
   * @returns {Promise<{jobId: string}>}
   */
  async function createJob(input) {
    return serialised(() => createJobNow(input));
  }

  /**
   * Run one quota-checked write at a time in this process: a create and a retry must not both pass the allowance and
   * then queue (SEC-11). The chain survives a rejection, so one failure does not wedge the queue.
   * @template T
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  function serialised(work) {
    const run = createChain.then(work, work);
    createChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Create a job, then run it (API_ENDPOINTS §8, 202).
   *
   * A `reviewed_v1` job fixes its slots at creation (`difficultyPlanJson`) and runs the
   * two-generator/one-reviewer gate. `createJob` serializes callers around this path so the
   * quota check and the insert cannot race.
   *
   * @param {{competencyIds: string[], count: number, difficulty: string | undefined,
   *   difficultyMix?: {easy: number, medium: number, hard: number}}} input
   * @returns {Promise<{jobId: string}>}
   */
  async function createJobNow({ competencyIds, count, difficulty, difficultyMix }) {
    const { provider, modelId } = await resolveGlobalModel();
    const jobId = newId();

    const plan = difficultyMix !== undefined
      ? { difficultyMix: { easy: difficultyMix.easy ?? 0, medium: difficultyMix.medium ?? 0, hard: difficultyMix.hard ?? 0 } }
      : { difficulty };
    // The plan is validated here so an incoherent mix never reaches the runner.
    planSlots({ competencyIds, count, ...plan });
    await prisma.$transaction(async (tx) => {
      await assertJobQuota(tx, Date.now());
      await tx.generationJob.create({
        data: {
          id: jobId,
          competencyIdsJson: JSON.stringify(competencyIds),
          count,
          status: 'queued',
          providerId: provider.id,
          taskModel: modelId,
          promptVersion: `${QUESTION_PROMPT_V4.id}@${QUESTION_PROMPT_V4.version}`,
          producedCount: 0,
          quarantinedCount: 0,
          partial: 0,
          difficultyPlanJson: JSON.stringify(plan),
          workflowVersion: REVIEWED_WORKFLOW,
          createdAt: new Date().toISOString(),
        },
      });
    });
    schedule(jobId);
    return { jobId };
  }

  /**
   * Run one `reviewed_v1` job. `active` holds a job for the whole run, so a
   * second schedule of the same job cannot overlap it.
   * @param {string} jobId
   */
  async function runJob(jobId) {
    if (active.has(jobId)) return;
    active.add(jobId);
    try {
      const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
      if (job === null) return;
      if (job.workflowVersion !== REVIEWED_WORKFLOW) {
        await markReviewedFailed(jobId);
        return;
      }
      await runReviewedJob(job);
    } catch (error) {
      // A crash outside the per-slot handling must leave the job terminal and retryable, not `running` forever.
      await markReviewedFailed(jobId);
      throw error;
    } finally {
      active.delete(jobId);
    }
  }

  /**
   * `POST /generation-jobs/:id/retry` (API_ENDPOINTS §8; FR-G8). A retry is a new
   * provider request on the same pair; the pair must still be tested.
   * @param {string} jobId
   * @returns {Promise<{jobId: string, status: string}>}
   */
  async function retryJob(jobId) {
    return serialised(() => retryJobNow(jobId));
  }

  /**
   * Re-queue one job. A retry starts a provider request, so it spends the same allowance as a create and runs under
   * the same lock (SEC-11).
   * @param {string} jobId
   * @returns {Promise<{jobId: string, status: string}>}
   */
  async function retryJobNow(jobId) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null) throw notFound('generation_job', jobId);
    const provider = await prisma.provider.findUnique({ where: { id: job.providerId } });
    if (provider === null || !isPairTested(provider, job.taskModel)) {
      throw conflict('generation_job', 'provider_untested', 'Test this provider and model before retrying.');
    }
    // A reviewed job's events are append-only, so a retry cannot delete failed attempts.
    // It only re-queues a non-terminal job that already wrote events (the run was cut short);
    // stored slots are skipped by the runner, and every event stays.
    if (active.has(jobId)) {
      throw conflict('generation_job', 'not_retryable', 'This job is already running.');
    }
    const events = await loadAttempts(jobId);
    if (!reviewedHasWork(job, events)) {
      throw conflict('generation_job', 'not_retryable', 'This job has no unfinished slot left to resume.');
    }
    await assertJobQuota(prisma, Date.now());
    await lockedJobUpdate(prisma, jobId, { status: 'queued', partial: 0 });
    schedule(jobId);
    return { jobId, status: 'queued' };
  }

  /**
   * Resume every leftover `reviewed_v1` job on start. The event log is the restore
   * point, so no stored question can be re-generated.
   * @returns {Promise<{resumed: string[], interrupted: string[]}>}
   */
  async function inspectOnStart() {
    const leftovers = await prisma.generationJob.findMany({ where: { status: { in: ['queued', 'running'] } } });
    /** @type {string[]} */
    const resumed = [];
    for (const job of leftovers) {
      resumed.push(job.id);
      schedule(job.id);
    }
    return { resumed, interrupted: [] };
  }

  /**
   * The `JobReport` of GENERATION_JOBS §3 for one job.
   * @param {string} jobId
   * @returns {Promise<object>}
   */
  async function getReport(jobId) {
    /**
     * Every stored question's brief, in one read (AUD-28). A failed read leaves the ids with empty stems, so the list
     * still opens the question instead of failing the report.
     * @param {string[]} questionIds
     * @returns {Promise<Map<string, {questionId: string, stem: string, lifecycle: string}>>}
     */
    async function briefs(questionIds) {
      try {
        return await seams.findQuestionBriefs(questionIds);
      } catch {
        return new Map();
      }
    }
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null) throw notFound('generation_job', jobId);
    const events = await loadAttempts(jobId);
    let originals;
    try {
      originals = reviewedPlan(job);
    } catch {
      originals = [];
    }
    const report = toReviewedJobReport(job, [...originals, ...replacementSlots(events)], events);
    // The screen reads the stored-question list. One entry per stored question, carrying the
    // slot/attempt/agent the report contract documents.
    const stored = new Map();
    for (const event of events) {
      if (event.kind !== 'stored' || typeof event.questionId !== 'string' || stored.has(event.questionId)) continue;
      stored.set(event.questionId, {
        questionId: event.questionId,
        slotIndex: event.slotIndex,
        attemptNo: event.attemptNo,
        agent: event.agent,
      });
    }
    const briefById = await briefs([...stored.keys()]);
    report.questions = [...stored.values()].map((row) => ({ ...row, ...briefById.get(row.questionId) ?? { stem: '', lifecycle: 'active' } }));
    return report;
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

  /**
   * The scrubbed attempt history of one job (bounded): what each generator and
   * reviewer call produced, and why an attempt was refused. Raw provider text is
   * omitted; `reviewJson` is reduced to its decision facts, never the full
   * candidate.
   * @param {string} jobId
   * @param {number} [limit]
   * @returns {Promise<object[]>}
   */
  async function getAttempts(jobId, limit = 500) {
    const job = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (job === null) throw notFound('generation_job', jobId);
    const events = await loadAttempts(jobId);
    const take = Math.min(Math.max(Number.isSafeInteger(limit) && limit > 0 ? limit : 500, 1), 1000);
    return events.slice(-take).map((event) => ({
      id: event.id,
      slotIndex: event.slotIndex,
      attemptNo: event.attemptNo,
      kind: event.kind,
      agent: event.agent,
      competencyId: event.competencyId,
      difficulty: event.difficulty,
      decision: event.decision ?? null,
      questionId: event.questionId ?? null,
      replacesSlotIndex: event.replacesSlotIndex ?? null,
      failureCategory: event.failureCategory ?? null,
      modelId: event.modelId ?? null,
      generatorPromptVersion: event.generatorPromptVersion ?? null,
      reviewerPromptVersion: event.reviewerPromptVersion ?? null,
      createdAt: event.createdAt,
    }));
  }

  // `active` is exposed so the purge can ask whether this process is working a job right now (PURGE_SPEC §4.3); the
  // purge's own row locks are the actual guarantee.
  /**
   * Stop starting new jobs. In-flight work is left to the caller to drain; on the next start
   * `inspectOnStart` reconciles whatever this process could not finish (GENERATION_JOBS §5).
   */
  function stopScheduling() {
    stopping = true;
  }

  return { createJob, retryJob, runJob, inspectOnStart, getReport, listJobs, getAttempts, active, stopScheduling };
}
