/**
 * The full route table.
 *
 * Domain modules register their own routes here, so this file lists modules and
 * nothing else — it is the one place to see which domains are wired.
 */

import { randomUUID } from 'node:crypto';
import { createRouter } from '../http/router.js';
import { conflict } from '../errors.js';
import { nowIso } from '../db/ids.js';
import { loadConfig } from '../config.js';
import { connect } from '../db/client.js';
import { candidateHash, contentHash } from '../domain/question-validation.js';
import { assetBundleFrom } from '../domain/svg-asset.js';
import { insertQuestion, findQuestion, serializeAssets } from '../repositories/question.js';
import { createProviderStore, transportFor } from '../repositories/provider.js';
import { loadRouting } from '../repositories/routing.js';
import { createGenerationService } from '../repositories/generation-job.js';
import { createPurgeService, liveJobProbe } from '../repositories/purge.js';
import { recordValidation, validateAndRecord } from '../repositories/question-validation.js';
import { QUESTION_PROMPT } from '../prompts/question.v1.js';
import { registerHealthRoutes } from './health.js';
import { registerExamConfigRoutes } from './exam-configs.js';
import { registerPackageRoutes } from './packages.js';
import { registerSessionRoutes } from './sessions.js';
import { registerQuestionRoutes } from './questions.js';
import { registerMaterialRoutes } from './materials.js';
import { registerTaxonomyRoutes } from './taxonomy.js';
import { registerGenerationRoutes } from './generation.js';
import { registerProviderRoutes } from './providers.js';
import { registerNotificationRoutes } from './notifications.js';
import { registerAnalyticsRoutes } from './analytics.js';
import { registerBootstrapRoutes } from './bootstrap.js';
import { registerPurgeRoutes } from './purge.js';

/**
 * Build the router with every domain mounted.
 * @param {{pool: import('pg').Pool, prisma?: any, now?: () => number, nowIso?: () => string,
 *   providerStore?: any, fetchImpl?: typeof fetch, generation?: any,
 *   materialGeneration?: any}} deps
 * @returns {ReturnType<typeof createRouter>}
 */
export function buildRouter(deps) {
  const router = createRouter();
  const { pool } = deps;
  // D2's seams: defaults when the caller passes none; `prisma` opens the process client on first use when absent.
  const prisma = deps.prisma ?? lazyPrisma();
  const now = deps.now ?? Date.now;
  const clock = deps.nowIso ?? (() => new Date().toISOString());

  registerHealthRoutes(router, pool);
  registerBootstrapRoutes(router, { pool, prisma, providerStore: deps.providerStore });
  registerTaxonomyRoutes(router, { pool });
  registerExamConfigRoutes(router, { prisma, nowIso: clock });
  registerPackageRoutes(router, { prisma, pool, now, nowIso: clock, isJobRunning: deps.isJobRunning });
  registerSessionRoutes(router, { prisma, now, nowIso: clock });
  registerQuestionRoutes(router, { pool, isJobRunning: deps.isJobRunning });
  registerMaterialRoutes(router, { pool });
  registerAnalyticsRoutes(router, { prisma, pool, nowIso: clock });
  registerNotificationRoutes(router, { prisma });

  // Optional seams: a module is wired only when its collaborator exists, so a missing provider
  // configuration cannot render the rest of the app unreachable.
  if (deps.providerStore !== undefined) {
    registerProviderRoutes(router, { prisma, providerStore: deps.providerStore, fetchImpl: deps.fetchImpl });
  }
  if (deps.generation !== undefined) {
    registerGenerationRoutes(router, {
      prisma, generation: deps.generation, materialGeneration: deps.materialGeneration ?? null,
    });
  }
  // The fresh start is destructive, so it is wired only when the caller opts in: `main.js` passes `purge: true`.
  if (deps.purge === true) registerPurgeRoutes(router, { pool, isJobRunning: deps.isJobRunning });
  return router;
}

/**
 * Adapt a Prisma transaction client to the one method `insertQuestion` (a `pg`-client function) uses.
 *
 * The D3 question writer was written against `pg`; the generation runner holds a Prisma transaction client. Passing
 * the Prisma client itself failed at runtime (`tx.query is not a function`) and crashed every generation job.
 * Parameters stay bound by PostgreSQL (`$1…`), never interpolated into the statement.
 *
 * @param {{$queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>}} tx
 * @returns {{query: (sql: string, params?: unknown[]) => Promise<unknown>}} the `pg`-shaped client
 */
/**
 * The scoring version a new draft's key is authored against — the same rule as `currentScoringVersion` in
 * `routes/questions.js` (the live usable CPNS config). Read through the transaction client so the draft and the batch
 * row still commit together.
 * @param {any} tx
 * @returns {Promise<number>}
 */
async function scoringVersionFor(tx) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT "scoringVersion" FROM "exam_config"
      WHERE "pathway" = 'CPNS' AND "dataProvenance" = 'seed' AND "state" IN ('official_verified', 'provisional')
      ORDER BY ("state" = 'official_verified') DESC, "configVersion" DESC, "id" ASC
      LIMIT 1`,
  );
  const version = rows[0]?.scoringVersion;
  if (typeof version !== 'number') {
    throw conflict('exam_config', 'no_usable_config', 'No CPNS examination configuration can back a question.');
  }
  return version;
}

/**
 * The answer key a generated question is stored with (SCORING_METHODOLOGY §2.2, §3.1).
 *
 * The model is asked for the key, but its weights are not trusted: SKD marks one keyed option at the per-question
 * maximum (5) and the rest at 0, and the app refuses any other TWK/TIU shape. The keyed option is the one the model
 * scored highest; the model's scores are otherwise discarded. A TKP key keeps the model's weights and justifications
 * — its options carry no right answer, only attainment — and is checked by the validation run like any other.
 * A key from which no single keyed option can be read fails validation, writes nothing and is counted `rejected`.
 *
 * @param {string} test the competency's test (the question inherits it)
 * @param {object} proposed the key the provider returned
 * @param {string} id the question id (V-06 identity)
 * @param {number} scoringVersion the version the weights are authored against
 * @returns {object}
 */
function aiAnswerKey(test, proposed, id, scoringVersion) {
  const scores = proposed !== null && typeof proposed === 'object' && typeof proposed.optionScores === 'object' && proposed.optionScores !== null
    ? /** @type {Record<string, unknown>} */ (proposed.optionScores)
    : {};
  if (test === 'TKP') return { ...proposed, questionId: id, scoringVersion };
  const ranked = Object.entries(scores).filter(([, weight]) => Number.isSafeInteger(weight) && Number(weight) > 0);
  const keyed = ranked.length === 0 ? null : ranked.reduce((best, entry) => (Number(entry[1]) > Number(best[1]) ? entry : best))[0];
  const optionScores = Object.fromEntries(Object.keys(scores).map((option) => [option, option === keyed ? 5 : 0]));
  return { optionScores, unansweredScore: 0, maxScore: 5, questionId: id, scoringVersion };
}

/**
 * Give a Prisma transaction client the `pg` shape the question repositories read.
 *
 * They were written against `pg`, whose `query()` resolves `{ rows }`; the adapter's `$queryRawUnsafe` resolves the
 * rows array itself. Wrapping it here keeps one repository implementation for both callers (AUD-95).
 *
 * @param {{$queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>}} tx
 * @returns {{query: (sql: string, params?: unknown[]) => Promise<{rows: any[]}>}}
 */
function pgClientOver(tx) {
  return {
    query: async (sql, params = []) => ({ rows: await tx.$queryRawUnsafe(sql, ...params) }),
  };
}

/**
 * Build the collaborator `buildRouter` needs for the AI domains: the provider store over the
 * process secret store, the generation service over the seams that touch D3's question storage,
 * and the prompt template.
 *
 * It lives here so `main.js` wires the same objects the tests do, and so the seams are stated
 * once: `insertDraft` maps a generated question onto D3's `insertQuestion` inside the caller's
 * Prisma transaction (`tx` is a Prisma client; the SQL goes through the same pool).
 *
 * @param {{prisma: any, pool: import('pg').Pool, secretStore: any, installId: string,
 *   logger?: {info: Function, error: Function}, fetchImpl?: typeof fetch}} deps
 * @returns {{providerStore: any, generation: any}}
 */
export function createAiServices({ prisma, pool, secretStore, installId, logger = console, fetchImpl }) {
  const providerStore = createProviderStore({ prisma, secretStore, installId, logger });
  const generation = createGenerationService({
    prisma,
    logger,
    loadRouting: () => loadRouting(prisma),
    seams: {
      readKey: (providerId) => providerStore.readKey(providerId),
      transportFor: (row) => transportFor({ row, readKey: providerStore.readKey, fetchImpl }),
      loadCompetency: async (competencyId) => {
        const row = await prisma.competency.findUnique({ where: { id: competencyId } });
        if (row === null) throw conflict('competency', 'not_found', 'The competency no longer exists.');
        return { competencyId: row.id, test: row.test, label: row.label, goal: row.goal };
      },
      /**
       * Store one generated question (QUESTION_GENERATION §3, AUD-95). It is written only when the
       * shared validation run passes: the row, its first version and its validation record commit
       * inside the caller's per-question transaction, and the question is stored `active` and
       * eligible. A failed run returns `null`; the runner counts it `rejected` and writes no row.
       */
      insertDraft: async (prismaTx, { jobId, batchId, question, competencyId, index }) => {
        void index;
        if (typeof competencyId !== 'string' || competencyId === '') {
          throw new TypeError(`insertDraft received no competencyId (got ${typeof competencyId}).`);
        }
        const id = `q-${randomUUID()}`;
        const assets = assetBundleFrom({
          stemAsset: question.assets?.stemAsset ?? question.stemAsset ?? question.stem?.asset,
          optionAssets: question.assets?.optionAssets ?? question.optionAssets,
          options: question.options,
        });
        const hashArgs = {
          stem: question.stem, options: question.options, explanation: question.explanation,
          stemAsset: assets?.stemAsset, optionAssets: assets?.optionAssets,
        };
        const hash = contentHash(hashArgs);
        // The model returns the question content only: `test` is the competency's (the prompt's `test` slot) and the
        // key carries the scoring version its weights were authored against (SCORING_METHODOLOGY §2.2), which the
        // client never supplies. Reading them here keeps the question scorable.
        const competency = await prismaTx.competency.findUnique({ where: { id: competencyId }, select: { test: true } });
        if (competency === null) throw conflict('competency', 'not_found', 'The competency no longer exists.');
        const scoringVersion = await scoringVersionFor(prismaTx);
        // `insertQuestion` speaks the `pg` client's `query(sql, params)`; a Prisma transaction client does not, so the
        // two calls go through `$queryRawUnsafe` inside that same transaction.
        const client = pgClientOver(prismaTx);
        // `pg_advisory_xact_lock` returns `void`, which the Prisma adapter cannot deserialize; cast to text so the
        // same statement works through `$queryRawUnsafe` and through a `pg` client.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [hash]);
        // Same scene with new numbers is the same question: lock on the number-free hash too, so two batches racing on
        // one scene serialise and the second meets the first's row in the duplicate check.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [candidateHash(hashArgs)]);
        // Server-owned key fields: the version its weights were authored against (SCORING_METHODOLOGY §2.2) and the
        // identity the key validator requires equal to the question id (V-06). The model supplies neither.
        const answerKey = aiAnswerKey(competency.test, /** @type {object} */ (question.answerKey), id, scoringVersion);
        const provenance = {
          kind: 'ai_generated',
          providerId: question.providerId ?? null,
          modelId: question.modelId ?? null,
          promptTemplateId: QUESTION_PROMPT.id,
          promptVersion: QUESTION_PROMPT.version,
          generationId: jobId,
          batchId,
          generatedAt: nowIso(),
        };
        const record = await validateAndRecord(client, {
          questionId: id,
          test: competency.test,
          competencyId,
          stem: question.stem,
          stimulus: question.stimulus,
          options: question.options,
          answerKey,
          explanation: question.explanation,
          assets,
          difficultyAiInitial: question.difficultyAiInitial ?? 'medium',
          provenance,
          contentVersion: 1,
          // The candidate has no `question` row yet and a refused one never gets one. `persist: false` still runs the
          // whole validation (including the duplicate read); the record is written only on a pass, after the row.
          persist: false,
          // The provider reuses a scene and swaps the figures; for duplicate identity its numbers are ignored.
          candidateHash: true,
        });
        if (record.result !== 'pass') return null;
        await insertQuestion(client, {
          id,
          test: competency.test,
          competencyId,
          stimulus: question.stimulus ?? '',
          stem: question.stem,
          optionsJson: question.options,
          answerKey,
          explanation: question.explanation,
          assetJson: serializeAssets(assets),
          difficultyAiInitial: question.difficultyAiInitial ?? 'medium',
          lifecycle: 'active',
          provenanceJson: JSON.stringify(provenance),
          contentHash: hash,
          taxonomyVersion: '',
          createdAt: nowIso(),
        });
        // The row exists now, so the same run's record can name it (FK `validation_record_questionId_fkey`).
        await recordValidation(client, record);
        return id;
      },
      findQuestionBrief: async (questionId) => {
        const row = await findQuestion(pool, questionId);
        return row === null ? null : { questionId: row.id, stem: row.stem, lifecycle: row.lifecycle };
      },
    },
  });
  // The purge needs to know whether this process is working a generation job (PURGE_SPEC §4.3); the runner exposes the
  // set of jobs it holds. `main.js` mounts the purge routes when the AI services exist, as it does for generation.
  const isJobRunning = liveJobProbe(generation);
  const purge = createPurgeService({ pool, isJobRunning, logger });
  return { providerStore, generation, purge, isJobRunning };
}

/**
 * A Prisma client opened on first use, for `main.js`, which passes only the pool. The pool is created by `connect`,
 * so the start path's own probe still means what it says.
 * @returns {object} a proxy that forwards every property to the client once
 */
function lazyPrisma() {
  /** @type {object | null} */
  let client = null;
  const open = () => (client ??= connect(loadConfig()).prisma);
  return new Proxy({}, { get: (_target, key) => Reflect.get(open(), key) });
}
