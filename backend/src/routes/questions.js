/**
 * `/questions` and `/question-reports` (API_ENDPOINTS §6, AUD-95).
 *
 * One path for every question, whatever produced it: creation validates and stores the row
 * `active`; an edit re-validates and keeps it `active` or quarantines it; a legacy row is activated
 * by validating its stored content. No route here decides a threshold or a score.
 */

import { randomUUID } from 'node:crypto';
import { nowIso } from '../db/ids.js';
import { conflict, notFound, validationError } from '../errors.js';
import { asObject, boundedText, FieldErrors } from '../http/validation.js';
import { isActivatable, isEligible, isLegalTransition } from '../domain/question-lifecycle.js';
import { contentHash } from '../domain/question-validation.js';
import { assetBundleFrom, validateSvgAsset } from '../domain/svg-asset.js';
import { LOCAL_USER, duplicateClusters, listQuestions, parseListFilters } from '../repositories/question-bank.js';
import { validateAndRecord } from '../repositories/question-validation.js';
import { createPurgeService } from '../repositories/purge.js';
import { parseBody } from '../domain/validate.js';
import {
  appendContentVersion, assertId, findQuestion, findReport, insertQuestion,
  insertReport, insertReview, latestValidation, openReports, openSessionHoldsKey, parseAssetJson,
  requireQuestion, resolveReport, sessionsUsing, serializeAssets, toQuestion, updateState, versionHistory,
} from '../repositories/question.js';
import { findNode } from '../repositories/competency.js';

/** Closed sets of REPORT_SPEC — DATABASE_SCHEMA C-9. */
const SEVERITIES = Object.freeze(['critical', 'non_critical']);
const CATEGORIES = Object.freeze(['wrong_key', 'ambiguous', 'typo', 'explanation_unclear', 'other']);
const RESOLUTIONS = Object.freeze(['repaired', 'withdrawn', 'rejected']);
/** The content fields an edit may carry (API_SPECIFICATION §7.1a). */
const EDITABLE_CONTENT = Object.freeze(['stem', 'stimulus', 'options', 'explanation', 'answerKey', 'assets']);

/**
 * Run `work(client)` inside one transaction.
 * @param {import('pg').Pool} pool
 * @param {(client: import('pg').PoolClient) => Promise<any>} work
 */
async function inTransaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Validate optional inline SVG fields on a create/edit body. Structural V-14 is repeated in the
 * shared validation run; this edge check names the offending wire path in the 400.
 * @param {{assets?: unknown, options?: unknown}} input
 * @param {import('../http/validation.js').FieldErrors} errors
 */
function validateAssetInput(input, errors) {
  const assets = input.assets;
  if (assets !== undefined && (assets === null || typeof assets !== 'object' || Array.isArray(assets))) {
    errors.add('assets', 'assets must be an object.', 'type');
    return;
  }
  const bundle = /** @type {{stemAsset?: unknown, optionAssets?: unknown} | undefined} */ (assets);
  if (bundle?.stemAsset !== undefined) {
    const result = validateSvgAsset(bundle.stemAsset);
    if (!result.ok) errors.add('assets.stemAsset', `Invalid SVG asset: ${result.reason}.`, 'V-14');
  }
  if (bundle?.optionAssets !== undefined) {
    if (!Array.isArray(bundle.optionAssets)) errors.add('assets.optionAssets', 'optionAssets must be an array.', 'type');
    else bundle.optionAssets.forEach((asset, index) => {
      if (asset === null || asset === undefined) return;
      const result = validateSvgAsset(asset);
      if (!result.ok) errors.add(`assets.optionAssets[${index}]`, `Invalid SVG asset: ${result.reason}.`, 'V-14');
    });
  }
  if (Array.isArray(input.options)) {
    input.options.forEach((option, index) => {
      if (option === null || typeof option !== 'object') return;
      const asset = /** @type {{asset?: unknown}} */ (option).asset;
      if (asset === undefined || asset === null) return;
      const result = validateSvgAsset(asset);
      if (!result.ok) errors.add(`options[${index}].asset`, `Invalid SVG asset: ${result.reason}.`, 'V-14');
    });
  }
}

/**
 * Parse and validate a manual-create body (§6 `POST /questions`, FR-Q6).
 * @param {unknown} body
 * @returns {{test: string, competencyId: string, stimulus: string | null, stem: string,
 *   options: {key: string, text: string}[], answerKey: object, explanation: string,
 *   difficultyAiInitial: string}}
 */
export function parseCreateBody(body) {
  const input = asObject(body);
  const errors = new FieldErrors();
  const allowed = ['test', 'competencyId', 'stimulus', 'stem', 'options', 'answerKey',
    'explanation', 'difficultyAiInitial', 'assets'];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) errors.add(key, `${key} is not accepted.`, 'unknown_field');
  }
  if (!['TWK', 'TIU', 'TKP'].includes(input.test)) errors.add('test', 'test must be TWK, TIU or TKP.', 'enum');
  if (typeof input.competencyId !== 'string' || input.competencyId.length === 0) {
    errors.add('competencyId', 'competencyId is required.', 'required');
  }
  if (input.stimulus !== undefined && input.stimulus !== null && typeof input.stimulus !== 'string') {
    errors.add('stimulus', 'stimulus must be a string.', 'type');
  }
  const stem = boundedText(errors, input.stem, 'stem', 4000);
  const explanation = boundedText(errors, input.explanation, 'explanation', 8000);
  if (!['easy', 'medium', 'hard'].includes(input.difficultyAiInitial)) {
    errors.add('difficultyAiInitial', 'difficultyAiInitial must be easy, medium or hard.', 'enum');
  }
  if (!Array.isArray(input.options) || input.options.length < 4 || input.options.length > 5) {
    errors.add('options', 'options must hold 4 or 5 entries.', 'length');
  }
  validateAssetInput(input, errors);
  errors.throwIfAny();
  const options = /** @type {{key: string, text: string}[]} */ (input.options);
  const assets = assetBundleFrom({
    stemAsset: /** @type {{stemAsset?: unknown} | undefined} */ (input.assets)?.stemAsset,
    optionAssets: /** @type {{optionAssets?: unknown[]} | undefined} */ (input.assets)?.optionAssets,
    options,
  });
  return {
    test: /** @type {string} */ (input.test),
    competencyId: /** @type {string} */ (input.competencyId),
    stimulus: typeof input.stimulus === 'string' ? input.stimulus : null,
    stem: /** @type {string} */ (stem),
    options,
    answerKey: /** @type {object} */ (input.answerKey),
    explanation: /** @type {string} */ (explanation),
    difficultyAiInitial: /** @type {string} */ (input.difficultyAiInitial),
    assets,
  };
}

/**
 * Refuse a body whose content is an existing non-archived question (V-08, critical).
 * A duplicate is a validation failure on the content, not a conflict: the request is well formed
 * and a different body would be accepted.
 * @param {import('pg').Pool} pool
 * @param {{questionId: string, contentHash: string, stem: string}} input
 */
/** The `400` a failed validation run answers with: one field error per failed check (API_ENDPOINTS §6). */
function failedValidation(record) {
  return validationError(record.layers[0].checks.filter((c) => !c.passed).map((c) => ({
    path: 'content', message: c.message ?? `Check ${c.id} failed.`, rule: c.id,
  })));
}

async function lockContentHash(tx, hash) {
  // Creation coordination only (QUESTION_SPECIFICATION §7.1): two inserts of the same content run one
  // after the other, so the second sees the first (V-08). Not a database guarantee — no unique index.
  // Cast the `void` result: the generation seam runs this same statement through Prisma's `$queryRawUnsafe`.
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))::text', [hash]);
}

/**
 * The `scoringVersion` a new answer key is authored against: the same config resolution a session uses
 * (CPNS_2026_REGULATIONS §4.2.1 order 2, `session.js` `resolveConfig`). Row-safe through raw SQL because this route
 * holds the pool, not the Prisma client.
 * @param {import('pg').Pool} pool
 * @returns {Promise<number>}
 */
async function currentScoringVersion(pool) {
  const { rows } = await pool.query(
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
 * Register the question, report and batch routes.
 * @param {ReturnType<import('../http/router.js').createRouter>} router
 * @param {{pool: import('pg').Pool, isJobRunning?: (jobId: string | null) => boolean}} deps
 */
export function registerQuestionRoutes(router, { pool, isJobRunning = () => false }) {
  router.add('GET', '/questions', async ({ query }) => {
    const filters = parseListFilters(query, (fields) => {
      throw validationError(fields);
    });
    return { data: await listQuestions(pool, filters) };
  });

  router.add('GET', '/questions/duplicates', async () => ({ data: await duplicateClusters(pool) }));

  router.add('GET', '/questions/:id', async ({ params }) => {
    const row = await requireQuestion(pool, assertId(params.id));
    return {
      data: {
        ...toQuestion(row),
        validation: await latestValidation(pool, row.id),
        versionHistory: await versionHistory(pool, row.id),
        sessions: await sessionsUsing(pool, row.id),
      },
    };
  });

  /**
   * Create a question (API_ENDPOINTS §6, QUESTION_SPECIFICATION §6.1). It is stored `active` and
   * eligible only when the validation run passes; a failure stores nothing and answers `400` with
   * the failing checks.
   */
  router.add('POST', '/questions', async ({ body }) => {
    const input = parseCreateBody(body);
    const id = `q-${randomUUID()}`;
    const createdAt = nowIso();

    // Provenance on arrival (BR-Q1): origin only — the sampling record is no longer part of it.
    const provenance = { kind: 'human_authored', authoredAt: createdAt };
    // SCORING_METHODOLOGY §2.2: an answer key carries the `scoringVersion` its weights were authored against. The
    // client does not supply it; the live config's version is the one a session frozen from it will check (PF-04).
    const scoringVersion = await currentScoringVersion(pool);
    // Server-owned key fields: the version its weights were authored against, and the identity the key validator
    // requires to equal the question id (V-06). The client supplies neither.
    const answerKey = { ...input.answerKey, questionId: id, scoringVersion };
    const hashArgs = {
      stem: input.stem,
      options: input.options,
      explanation: input.explanation,
      stemAsset: input.assets?.stemAsset,
      optionAssets: input.assets?.optionAssets,
    };
    const hash = contentHash(hashArgs);

    await inTransaction(pool, async (tx) => {
      const node = await findNode(tx, input.competencyId);
      if (node === null) throw validationError([{ path: 'competencyId', message: 'competencyId does not exist.', rule: 'exists' }]);
      await lockContentHash(tx, hash);
      // The row is written first because `validation_record` has a foreign key to `question`: the record cannot name a
      // question that does not exist yet. A failed run rolls the whole transaction back, so nothing is stored and the
      // failure is reported from the record the caller still holds (AUD-95).
      await insertQuestion(tx, {
        id,
        test: input.test,
        competencyId: input.competencyId,
        // The column is NOT NULL; an absent stimulus is the empty string, as the AI seam already writes it.
        stimulus: input.stimulus ?? '',
        stem: input.stem,
        optionsJson: input.options,
        answerKey,
        explanation: input.explanation,
        assetJson: serializeAssets(input.assets),
        difficultyAiInitial: input.difficultyAiInitial,
        lifecycle: 'active',
        provenanceJson: JSON.stringify(provenance),
        contentHash: hash,
        // The taxonomy version a manual question is authored against. `ponytail:` a fixed label for
        // the single seeded taxonomy; make it a stored column on `competency` when a second version
        // is ever loaded.
        taxonomyVersion: 'CPNS-2026/1',
        createdAt,
      });
      const record = await validateAndRecord(tx, {
        questionId: id, test: input.test, competencyId: input.competencyId, stem: input.stem,
        stimulus: input.stimulus, options: input.options, answerKey, explanation: input.explanation,
        assets: input.assets, difficultyAiInitial: input.difficultyAiInitial, provenance, contentVersion: 1,
      });
      // V-08 is part of the run; the other failed checks reject the creation by the same rule.
      if (record.result !== 'pass') {
        // Throw inside the transaction so the row, its version and the record all roll back: a refused creation
        // stores nothing (AUD-95). The checks the caller reports are carried on the error.
        throw failedValidation(record);
      }
    });
    return { status: 201, data: toQuestion(await requireQuestion(pool, id)) };
  });

  /**
   * Edit content (API_SPECIFICATION §7.1a, QUESTION_SPECIFICATION §6.4, §7.1).
   *
   * `expectedVersion` guards the write: a stale value is `409 stale_version` and nothing is written.
   * A passing edit keeps the question `active`; a failing edit still stores the new version and a
   * failing validation record, then quarantines the question and takes it out of the pool.
   */
  router.add('PATCH', '/questions/:id', async ({ params, body }) => {
    const input = asObject(body);
    const errors = new FieldErrors();
    for (const key of Object.keys(input)) {
      if (key !== 'expectedVersion' && !EDITABLE_CONTENT.includes(key)) {
        errors.add(key, `${key} is not accepted; an edit carries expectedVersion and content fields.`, 'unknown_field');
      }
    }
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
      errors.add('expectedVersion', 'expectedVersion must be a positive integer.', 'required');
    }
    if (Object.keys(input).every((key) => key === 'expectedVersion')) {
      errors.add('content', 'At least one content field is required.', 'required');
    }
    validateAssetInput(input, errors);
    errors.throwIfAny();

    const id = assertId(params.id);
    // V-06 protection (API_ENDPOINTS §6): the *answer key* is refused while a frozen key is open.
    if (input.answerKey !== undefined && await openSessionHoldsKey(pool, id)) {
      throw conflict('question', 'key_frozen_by_open_session', 'The answer key cannot change while an open session holds it.');
    }

    const outcome = await inTransaction(pool, async (tx) => {
      const { rows } = await tx.query(`SELECT * FROM "question" WHERE id = $1 FOR UPDATE`, [id]);
      const row = rows[0];
      if (row === undefined) throw notFound('question', id);
      if (row.contentVersion !== input.expectedVersion) return { stale: true };
      if (row.lifecycle === 'archived') {
        throw conflict('question', 'illegal_transition', 'An archived question cannot be edited.');
      }

      const assetsFromInput = assetBundleFrom({
        stemAsset: /** @type {{stemAsset?: unknown} | undefined} */ (input.assets)?.stemAsset,
        optionAssets: /** @type {{optionAssets?: unknown[]} | undefined} */ (input.assets)?.optionAssets,
        options: input.options,
      });
      const next = {
        stem: typeof input.stem === 'string' ? input.stem : row.stem,
        stimulus: typeof input.stimulus === 'string' ? input.stimulus : row.stimulus,
        options: input.options ?? JSON.parse(row.optionsJson),
        explanation: typeof input.explanation === 'string' ? input.explanation : row.explanation,
        answerKey: input.answerKey ?? JSON.parse(row.answerKeyJson),
        assets: assetsFromInput ?? parseAssetJson(row.assetJson),
      };
      const hash = contentHash(next);
      const nextVersion = row.contentVersion + 1;
      const record = await validateAndRecord(tx, {
        questionId: id, test: row.test, competencyId: row.competencyId, stem: next.stem, stimulus: next.stimulus,
        options: next.options, answerKey: next.answerKey, explanation: next.explanation,
        assets: next.assets, difficultyAiInitial: row.difficultyAiInitial, provenance: JSON.parse(row.provenanceJson),
        contentVersion: nextVersion,
      });
      const passed = record.result === 'pass';
      const failedChecks = record.layers[0].checks.filter((c) => !c.passed).map((c) => c.id).join(',');
      // Order matters. `question_quarantined_reason_check` (B-9) refuses a quarantined row without a reason, and
      // `appendContentVersion` writes the lifecycle. So for a failing edit the reason goes in first; for a passing one
      // the reason is cleared after the lifecycle is no longer `quarantined` (the same constraint, other direction).
      if (!passed) await updateState(tx, id, { quarantinedReason: `validation:${failedChecks}` });
      await tx.query(`UPDATE "question" SET stimulus = $2 WHERE id = $1`, [id, next.stimulus]);
      await appendContentVersion(tx, id, {
        contentHash: hash,
        stem: next.stem,
        optionsJson: JSON.stringify(next.options),
        answerKeyJson: JSON.stringify(next.answerKey),
        explanation: next.explanation,
        assetJson: serializeAssets(next.assets),
        // A passing edit stays usable; a failing one leaves the pool (QUESTION_SPECIFICATION §6.4).
        lifecycle: passed ? 'active' : 'quarantined',
        provenanceJson: row.provenanceJson,
        createdAt: nowIso(),
      }, nextVersion);
      await updateState(tx, id, {
        dynamicEligible: passed ? 1 : 0,
        ...(passed ? { quarantinedReason: null } : {}),
      });
      await insertReview(tx, {
        id: `rv-${randomUUID()}`,
        questionId: id,
        reviewer: LOCAL_USER,
        reviewedAt: nowIso(),
        decision: 'edited',
        activity: 'content',
        editsJson: JSON.stringify(Object.keys(input).filter((key) => key !== 'expectedVersion')),
      });
      return { stale: false, passed, record };
    });
    if (outcome.stale) {
      throw conflict('question', 'stale_version', 'The question changed since it was loaded. Reload and re-apply the edit.');
    }
    return { data: toQuestion(await requireQuestion(pool, id)) };
  });

  /**
   * Activate a legacy row (API_SPECIFICATION §7.1, QUESTION_SPECIFICATION §3.3): re-validate the
   * stored content. A pass makes the row `active` and eligible and clears the reason; a failure
   * changes no content and no lifecycle — the single exception is an inconsistent
   * `dynamicEligible = 1`, corrected to `0` in the same transaction.
   */
  router.add('POST', '/questions/:id/activate', async ({ params }) => {
    const id = assertId(params.id);
    const outcome = await inTransaction(pool, async (tx) => {
      const { rows } = await tx.query(`SELECT * FROM "question" WHERE id = $1 FOR UPDATE`, [id]);
      const row = rows[0];
      if (row === undefined) throw notFound('question', id);
      if (!isActivatable(row.lifecycle)) return { refused: row.lifecycle };
      const record = await validateAndRecord(tx, {
        questionId: id, test: row.test, competencyId: row.competencyId, stem: row.stem, stimulus: row.stimulus,
        options: JSON.parse(row.optionsJson), answerKey: JSON.parse(row.answerKeyJson), explanation: row.explanation,
        difficultyAiInitial: row.difficultyAiInitial, provenance: JSON.parse(row.provenanceJson),
        contentVersion: row.contentVersion,
      });
      if (record.result !== 'pass') {
        // Nothing changes except an inconsistent flag: the row may not claim eligibility it does not have.
        if (row.dynamicEligible === 1) await updateState(tx, id, { dynamicEligible: 0 });
        return { failed: record };
      }
      await updateState(tx, id, { lifecycle: 'active', dynamicEligible: 1, quarantinedReason: null });
      await insertReview(tx, {
        id: `rv-${randomUUID()}`,
        questionId: id,
        reviewer: LOCAL_USER,
        reviewedAt: nowIso(),
        decision: 'accepted',
        activity: 'content',
        notes: 'activated',
      });
      return { passed: true };
    });
    if (outcome.refused !== undefined) {
      throw conflict('question', 'not_activatable', 'Only a draft, human-reviewed or quarantined question can be activated.');
    }
    if (outcome.failed !== undefined) throw failedValidation(outcome.failed);
    return { data: toQuestion(await requireQuestion(pool, id)) };
  });

  router.add('POST', '/questions/:id/archive', async ({ params }) => {
    const row = await requireQuestion(pool, assertId(params.id));
    if (row.lifecycle !== 'active') {
      throw conflict('question', 'illegal_transition', 'Only an active question can be archived.');
    }
    await inTransaction(pool, async (tx) => {
      await updateState(tx, row.id, { lifecycle: 'archived', dynamicEligible: 0 });
      await insertReview(tx, {
        id: `rv-${randomUUID()}`,
        questionId: row.id,
        reviewer: LOCAL_USER,
        reviewedAt: nowIso(),
        decision: 'accepted',
        activity: 'content',
        notes: 'archived',
      });
    });
    return { data: toQuestion(await requireQuestion(pool, row.id)) };
  });

  router.add('POST', '/questions/bulk', async ({ body }) => {
    const input = asObject(body);
    const errors = new FieldErrors();
    for (const key of Object.keys(input)) {
      if (key !== 'questionIds') errors.add(key, `${key} is not accepted.`, 'unknown_field');
    }
    if (!Array.isArray(input.questionIds) || input.questionIds.length === 0) {
      errors.add('questionIds', 'questionIds is required.', 'required');
    }
    errors.throwIfAny();
    const ids = /** @type {string[]} */ (input.questionIds);

    // FR-Q4: one bad id rejects the whole call (QUESTION_SPECIFICATION §3.2 bulk operation).
    await inTransaction(pool, async (tx) => {
      for (const id of ids) {
        const row = await findQuestion(tx, id);
        if (row === null) throw notFound('question', id);
        if (row.lifecycle !== 'active') {
          throw conflict('question', 'illegal_transition', 'Every submitted question must be active.');
        }
      }
      for (const id of ids) {
        await updateState(tx, id, { lifecycle: 'archived' });
        await insertReview(tx, {
          id: `rv-${randomUUID()}`,
          questionId: id,
          reviewer: LOCAL_USER,
          reviewedAt: nowIso(),
          decision: 'accepted',
          activity: 'content',
          notes: 'bulk archive',
        });
      }
    });
    return { data: { archived: ids.length } };
  });

  router.add('POST', '/questions/:id/quarantine', async ({ params, body }) => {
    const row = await requireQuestion(pool, assertId(params.id));
    const input = asObject(body);
    if (typeof input.reason !== 'string' || input.reason.trim().length === 0) {
      throw validationError([{ path: 'reason', message: 'reason is required.', rule: 'required' }]);
    }
    if (!isLegalTransition(row.lifecycle, 'quarantined')) {
      throw conflict('question', 'illegal_transition', 'That question cannot be quarantined from its current state.');
    }
    await inTransaction(pool, async (tx) => {
      await updateState(tx, row.id, { lifecycle: 'quarantined', dynamicEligible: 0, quarantinedReason: input.reason });
      await insertReview(tx, {
        id: `rv-${randomUUID()}`,
        questionId: row.id,
        reviewer: LOCAL_USER,
        reviewedAt: nowIso(),
        decision: 'reported',
        activity: 'report_triage',
        notes: input.reason,
      });
    });
    return { data: toQuestion(await requireQuestion(pool, row.id)) };
  });

  router.add('POST', '/questions/:id/reports', async ({ params, body }) => {
    const row = await requireQuestion(pool, assertId(params.id));
    const input = asObject(body);
    const errors = new FieldErrors();
    for (const key of Object.keys(input)) {
      if (!['severity', 'category', 'note'].includes(key)) errors.add(key, `${key} is not accepted.`, 'unknown_field');
    }
    if (!SEVERITIES.includes(input.severity)) errors.add('severity', 'severity must be critical or non_critical.', 'enum');
    if (!CATEGORIES.includes(input.category)) errors.add('category', 'category is not an accepted value.', 'enum');
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
      errors.add('note', 'note must be a string.', 'type');
    }
    errors.throwIfAny();

    const report = {
      id: `rpt-${randomUUID()}`,
      questionId: row.id,
      contentVersion: row.contentVersion,
      reportedAt: nowIso(),
      severity: /** @type {string} */ (input.severity),
      category: /** @type {string} */ (input.category),
      note: typeof input.note === 'string' ? input.note : null,
    };

    // §6.5(2): a critical report auto-quarantines in the same transaction; the final decision
    // stays with the user. A non-critical report stores the row and changes no state.
    await inTransaction(pool, async (tx) => {
      await insertReport(tx, report);
      if (report.severity === 'critical' && isLegalTransition(row.lifecycle, 'quarantined')) {
        await updateState(tx, row.id, { lifecycle: 'quarantined', dynamicEligible: 0, quarantinedReason: `report:${report.category}` });
      }
    });
    return { status: 201, data: report };
  });

  router.add('GET', '/question-reports', async () => ({ data: await openReports(pool) }));

  router.add('PATCH', '/question-reports/:id', async ({ params, body }) => {
    const report = await findReport(pool, assertId(params.id));
    if (report === null) throw notFound('question_report', params.id);
    const input = asObject(body);
    if (!RESOLUTIONS.includes(input.resolution)) {
      throw validationError([{ path: 'resolution', message: 'resolution is not an accepted value.', rule: 'enum' }]);
    }
    const resolution = /** @type {string} */ (input.resolution);

    // §6.5(4): the final decision is the user's. `repaired` records the repair act; the question's own
    // content edit (PATCH /questions/:id) is what returns it to `active`, never the report alone.
    await inTransaction(pool, async (tx) => {
      const resolved = await resolveReport(tx, report.id, { resolution, resolvedAt: nowIso() });
      if (!resolved) throw conflict('question_report', 'illegal_transition', 'The report is already resolved.');
      if (resolution === 'repaired') {
        const row = await findQuestion(tx, report.questionId);
        if (row !== null && isLegalTransition(row.lifecycle, 'human_reviewed')) {
          await updateState(tx, row.id, { lifecycle: 'human_reviewed', dynamicEligible: 0, quarantinedReason: null });
        }
      }
    });
    return { data: await findReport(pool, report.id) };
  });

  /**
   * Bulk delete of the selected questions (API_ENDPOINTS §6, PURGE_SPEC §3). This is not bulk archive: an archived
   * question stays in the bank, a deleted one leaves it for good. Every id is checked first — one unknown id refuses
   * the whole call and nothing changes (`404`), the same rule the archive operation follows — and then the selected
   * questions, their versions, records and reviews go in one transaction through the schema's own delete function.
   */
  router.add('POST', '/questions/bulk-delete', async ({ body }) => {
    const input = parseBody(body, [{
      name: 'questionIds', required: true, kind: 'stringArray', minItems: 1, itemMax: 500,
    }]);
    const questionIds = /** @type {string[]} */ (input.questionIds);
    const purge = createPurgeService({ pool, isJobRunning });
    const outcome = await purge.purge({ scope: 'question', targetIds: questionIds, allowTriggerBypass: true });
    return { data: { deletedCount: outcome.categories.find((c) => c.key === 'questions')?.count ?? 0, sessionsDeleted: outcome.categories.find((c) => c.key === 'sessions')?.count ?? 0 } };
  });

}
