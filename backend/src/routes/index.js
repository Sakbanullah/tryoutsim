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
import { insertQuestion, serializeAssets } from '../repositories/question.js';
import { createProviderStore, transportFor } from '../repositories/provider.js';
import { loadRouting } from '../repositories/routing.js';
import { createGenerationService } from '../repositories/generation-job.js';
import { createPurgeService, liveJobProbe } from '../repositories/purge.js';
import { recordValidation, validateAndRecord } from '../repositories/question-validation.js';
import { QUESTION_PROMPT } from '../prompts/question.v2.js';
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
import { registerBackupRoutes } from './backups.js';
import { registerSettingsRoutes } from './settings.js';
import { registerRestoreRoutes } from './restores.js';
import { registerAuthRoutes } from './auth.js';
import { createAnalyticsCache } from '../repositories/analytics-cache.js';

/**
 * Build the router with every domain mounted.
 * @param {{pool: import('pg').Pool, prisma?: any, now?: () => number, nowIso?: () => string,
 *   providerStore?: any, fetchImpl?: typeof fetch, generation?: any, materialGeneration?: any,
 *   ownerAuth?: any, cookieSecure?: boolean}} deps
 * @returns {ReturnType<typeof createRouter>}
 */
export function buildRouter(deps) {
  const router = createRouter();
  const { pool } = deps;
  // D2's seams: defaults when the caller passes none; `prisma` opens the process client on first use when absent.
  const prisma = deps.prisma ?? lazyPrisma();
  const now = deps.now ?? Date.now;
  const clock = deps.nowIso ?? (() => new Date().toISOString());
  // One cache per process, shared by the reads that fill it and the writes that invalidate it (AUD-138).
  const analyticsCache = deps.analyticsCache ?? createAnalyticsCache();

  registerHealthRoutes(router, pool);
  if (deps.ownerAuth !== undefined) registerAuthRoutes(router, { auth: deps.ownerAuth, secureCookie: deps.cookieSecure === true });
  registerBootstrapRoutes(router, { pool, prisma, providerStore: deps.providerStore, bootstrapCache: deps.bootstrapCache });
  registerTaxonomyRoutes(router, { pool });
  registerExamConfigRoutes(router, { prisma, nowIso: clock });
  registerPackageRoutes(router, { prisma, pool, now, nowIso: clock, isJobRunning: deps.isJobRunning });
  registerSessionRoutes(router, { prisma, now, nowIso: clock, analyticsCache });
  registerQuestionRoutes(router, { pool, isJobRunning: deps.isJobRunning });
  registerMaterialRoutes(router, { pool });
  registerAnalyticsRoutes(router, { prisma, pool, nowIso: clock, analyticsCache });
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
  if (deps.backup !== undefined) registerBackupRoutes(router, { backup: deps.backup, settings: deps.backupSettings });
  if (deps.backupSettings !== undefined) registerSettingsRoutes(router, { settings: deps.backupSettings });
  if (deps.restore !== undefined) registerRestoreRoutes(router, { restore: deps.restore });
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
 * The content-derived parts of one AI candidate: its assets, its exact content
 * hash and the arguments both hashes are computed from.
 * @param {object} question
 * @returns {{assets: object | null, hashArgs: object, hash: string}}
 */
function draftHashes(question) {
  const assets = assetBundleFrom({
    stemAsset: question.assets?.stemAsset ?? question.stemAsset ?? question.stem?.asset,
    optionAssets: question.assets?.optionAssets ?? question.optionAssets,
    options: question.options,
  });
  const hashArgs = {
    stem: question.stem,
    options: question.options,
    explanation: question.explanation,
    stemAsset: assets?.stemAsset,
    optionAssets: assets?.optionAssets,
  };
  return { assets, hashArgs, hash: contentHash(hashArgs) };
}

/**
 * The server-owned parts of one candidate: the test (the competency's) and the
 * answer key (its weights authored against the live scoring version, its identity
 * the question id V-06 requires). Reads only.
 * @param {any} tx Prisma client or transaction client
 * @param {{id: string, competencyId: string, question: object}} input
 */
async function draftIdentity(tx, { id, competencyId, question }) {
  const competency = await tx.competency.findUnique({ where: { id: competencyId }, select: { test: true } });
  if (competency === null) throw conflict('competency', 'not_found', 'The competency no longer exists.');
  const scoringVersion = await scoringVersionFor(tx);
  const answerKey = aiAnswerKey(competency.test, /** @type {object} */ (question.answerKey ?? {}), id, scoringVersion);
  return { test: competency.test, answerKey };
}

/** Every check of a validation record, flattened. */
function validationChecks(record) {
  return record.layers.flatMap((layer) => layer.checks);
}

/** Whether the only reason a validation failed is the duplicate check (V-08 exact, V-08b number-stripped). */
function duplicateOnly(record) {
  const failed = validationChecks(record).filter((check) => !check.passed).map((check) => check.id);
  return failed.length > 0 && failed.every((id) => id === 'V-08' || id === 'V-08b');
}

/**
 * Validate a candidate and, on a pass, write its question row and its validation
 * record inside the caller's transaction. Locks are taken before the duplicate
 * read so two racers on one scene serialise and the second meets the first's row.
 * @param {any} tx Prisma client or transaction client
 * @param {{question: object, competencyId: string, difficulty: string, provenance: object}} input
 * @returns {Promise<{id: string, record: object, hash: string}>}
 */
async function writeValidatedQuestion(tx, { question, competencyId, difficulty, provenance }) {
  const { assets, hashArgs, hash } = draftHashes(question);
  const client = pgClientOver(tx);
  const id = `q-${randomUUID()}`;
  // `pg_advisory_xact_lock` returns `void`, which the Prisma adapter cannot deserialize; cast to text so the same
  // statement works through `$queryRawUnsafe` and through a `pg` client.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [hash]);
  // Same scene with new numbers is the same question: lock on the number-free hash too.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [candidateHash(hashArgs)]);
  const identity = await draftIdentity(tx, { id, competencyId, question });
  const record = await validateAndRecord(client, {
    questionId: id,
    test: identity.test,
    competencyId,
    stem: question.stem,
    stimulus: question.stimulus,
    options: question.options,
    answerKey: identity.answerKey,
    explanation: question.explanation,
    assets,
    needsVisual: question.needsVisual,
    visualSpec: question.visualSpec,
    // The planned difficulty, never the generator's own claim (QUESTION_GENERATION §5).
    difficultyAiInitial: difficulty,
    provenance,
    contentVersion: 1,
    // The row does not exist yet; `persist: false` runs the whole validation including the duplicate read.
    persist: false,
    candidateHash: true,
    explanationGates: question.optionRationale !== undefined,
  });
  if (record.result !== 'pass') return { id, record, hash };
  await insertQuestion(client, {
    id,
    test: identity.test,
    competencyId,
    stimulus: question.stimulus ?? '',
    stem: question.stem,
    optionsJson: question.options,
    answerKey: identity.answerKey,
    explanation: question.explanation,
    assetJson: serializeAssets(assets),
    difficultyAiInitial: difficulty,
    lifecycle: 'active',
    provenanceJson: JSON.stringify(provenance),
    contentHash: hash,
    taxonomyVersion: '',
    createdAt: nowIso(),
  });
  // The row exists now, so the same run's record can name it (FK `validation_record_questionId_fkey`).
  await recordValidation(client, record);
  return { id, record, hash };
}

/**
 * Build the collaborator `buildRouter` needs for the AI domains: the provider store over the
 * process secret store, the generation service over the seams that touch D3's question storage,
 * and the prompt template.
 *
 * It lives here so `main.js` wires the same objects the tests do, and so the seams are stated
 * once: the legacy batch runner's `insertDraft` and the reviewed runner's `prepareDraft` /
 * `storeDraft` map a generated question onto D3's `insertQuestion` (`tx` is a Prisma transaction
 * client; the SQL goes through the same pool). `prepareDraft` reads only; `storeDraft` writes the
 * question, its validation record and the append-only `stored` event in one transaction.
 *
 * @param {{prisma: any, pool: import('pg').Pool, secretStore: any, installId: string,
 *   logger?: {info: Function, error: Function}, fetchImpl?: typeof fetch}} deps
 * @returns {{providerStore: any, generation: any}}
 */
export function createAiServices({ prisma, pool, secretStore, installId, logger = console, fetchImpl, lookupImpl }) {
  const providerStore = createProviderStore({ prisma, secretStore, installId, logger });
  const generation = createGenerationService({
    prisma,
    logger,
    loadRouting: () => loadRouting(prisma),
    seams: {
      readKey: (providerId) => providerStore.readKey(providerId),
      transportFor: (row) => transportFor({ row, readKey: providerStore.readKey, fetchImpl, lookupImpl }),
      loadCompetency: async (competencyId) => {
        const row = await prisma.competency.findUnique({ where: { id: competencyId } });
        if (row === null) throw conflict('competency', 'not_found', 'The competency no longer exists.');
        return { competencyId: row.id, test: row.test, label: row.label, goal: row.goal };
      },
      /**
       * Legacy batch seam (GENERATION_JOBS §4): store one generated question inside the
       * caller's per-question transaction. It is written only when the shared validation run
       * passes. A failed run returns `null`; the runner counts it `rejected` and writes no row.
       */
      insertDraft: async (prismaTx, { jobId, batchId, question, competencyId, index }) => {
        void index;
        if (typeof competencyId !== 'string' || competencyId === '') {
          throw new TypeError(`insertDraft received no competencyId (got ${typeof competencyId}).`);
        }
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
        // Legacy rows keep the generator's own claim (the default was `medium`); new reviewed
        // questions pass the planned slot difficulty to `storeDraft` instead.
        const difficulty = question.difficultyAiInitial ?? 'medium';
        const written = await writeValidatedQuestion(prismaTx, { question, competencyId, difficulty, provenance });
        return written.record.result === 'pass' ? written.id : null;
      },
      /**
       * `reviewed_v1` technical pre-check: the same validation run, no locks and no writes.
       * The runner turns a refusal into `technical_reject` or `duplicate` before any store.
       * @param {any} prismaClient
       * @param {{question: object, competencyId: string, difficulty: string}} input
       */
      prepareDraft: async (prismaClient, { question, competencyId, difficulty }) => {
        const id = `q-${randomUUID()}`;
        const provenance = { kind: 'ai_generated', promptTemplateId: QUESTION_PROMPT.id, promptVersion: QUESTION_PROMPT.version };
        const identity = await draftIdentity(prismaClient, { id, competencyId, question });
        const record = await validateAndRecord(pgClientOver(prismaClient), {
          questionId: id,
          test: identity.test,
          competencyId,
          stem: question.stem,
          stimulus: question.stimulus,
          options: question.options,
          answerKey: identity.answerKey,
          explanation: question.explanation,
          assets: draftHashes(question).assets,
          needsVisual: question.needsVisual,
          visualSpec: question.visualSpec,
          difficultyAiInitial: difficulty,
          provenance,
          contentVersion: 1,
          persist: false,
          candidateHash: true,
          explanationGates: question.optionRationale !== undefined,
        });
        return {
          ok: record.result === 'pass',
          duplicate: duplicateOnly(record),
          checks: validationChecks(record),
        };
      },
      /**
       * `reviewed_v1` store: re-validate inside a transaction (the final cross-agent
       * duplicate check), then write question + validation record + the `stored` event
       * together. A refusal writes nothing.
       * @param {any} tx Prisma transaction client
       */
      storeDraft: async (tx, { jobId, slotIndex, attemptNo, agent, competencyId, difficulty, question,
        promptTemplateId, promptVersion, modelId, replacesSlotIndex }) => {
        const provenance = {
          kind: 'ai_generated',
          providerId: question.providerId ?? null,
          modelId: modelId ?? question.modelId ?? null,
          promptTemplateId,
          promptVersion,
          generationId: jobId,
          slotIndex,
          attemptNo,
          generatedAt: nowIso(),
        };
        const written = await writeValidatedQuestion(tx, { question, competencyId, difficulty, provenance });
        if (written.record.result !== 'pass') {
          return { ok: false, duplicate: duplicateOnly(written.record), checks: validationChecks(written.record) };
        }
        await tx.generationAttempt.create({
          data: {
            id: `ga-${randomUUID()}`,
            jobId,
            slotIndex,
            attemptNo,
            kind: 'stored',
            agent,
            competencyId,
            difficulty,
            decision: 'pass',
            questionId: written.id,
            replacesSlotIndex: replacesSlotIndex ?? null,
            modelId: modelId ?? null,
            generatorPromptVersion: `${promptTemplateId}@${promptVersion}`,
            createdAt: nowIso(),
          },
        });
        return { ok: true, questionId: written.id, checks: validationChecks(written.record) };
      },
      findQuestionBriefs: async (questionIds) => {
        if (questionIds.length === 0) return new Map();
        const { rows } = await pool.query(
          'SELECT "id", "stem", "lifecycle" FROM "question" WHERE "id" = ANY($1::text[])',
          [questionIds],
        );
        return new Map(rows.map((row) => [row.id, { questionId: row.id, stem: row.stem, lifecycle: row.lifecycle }]));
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
