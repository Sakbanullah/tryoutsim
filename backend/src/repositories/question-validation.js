/**
 * One validation run against a stored question, shared by every path that writes content
 * (QUESTION_SPECIFICATION §5, AUD-95, 2026-11-14).
 *
 * The run is pure (`domain/question-validation.js`); this module only reads the facts it needs from
 * the database and writes the resulting `validation_record`. Callers own the transaction.
 */

import { randomUUID } from 'node:crypto';
import { nowIso } from '../db/ids.js';
import { candidateHash, contentHash, runTechnicalValidation } from '../domain/question-validation.js';
import { duplicateFacts } from './question-bank.js';
import { findNode } from './competency.js';
import { insertValidation } from './question.js';

/**
 * Validate one question's content and store the record in the caller's transaction.
 *
 * @param {import('pg').PoolClient} tx
 * @param {object} input
 * @param {string} input.questionId
 * @param {string} input.test
 * @param {string} input.competencyId
 * @param {string} input.stem
 * @param {string | null | undefined} input.stimulus
 * @param {unknown} input.options
 * @param {unknown} input.answerKey
 * @param {string} input.explanation
 * @param {{stemAsset?: object, optionAssets?: (object|null)[]}} [input.assets]
 * @param {boolean} [input.needsVisual] the candidate declares an illustration requirement
 * @param {object} [input.visualSpec] reviewed v4 structured visual; only used by V-17
 * @param {boolean} [input.explanationGates] run V-15a/b/c (reviewed v4 candidates)
 * @param {string} input.difficultyAiInitial
 * @param {{kind: string}} input.provenance
 * @param {number} input.contentVersion
 * @param {boolean} [input.persist] write the record now (default `true`). `false` is for a candidate whose row does
 *   not exist yet: call `recordValidation` with the same record once the row is written, so its foreign key holds.
 * @param {boolean} [input.candidateHash] hash the content for duplicate identity with the stem's numbers stripped
 *   (AI candidates repeating a scene); the stored question keeps its exact `contentHash`.
 * @returns {Promise<ReturnType<typeof runTechnicalValidation>>} the record (also written to `validation_record`)
 */
export async function validateAndRecord(tx, input) {
  // The duplicate identity is number-free for an AI candidate (its provider repeats scenes with new figures) and
  // exact for an authored question; the record still carries the stored question's exact `contentHash`, so
  // `isPassingForCurrentHash` compares the record to the row like for like.
  const hashArgs = {
    stem: input.stem,
    options: input.options,
    explanation: input.explanation,
    stemAsset: input.assets?.stemAsset,
    optionAssets: input.assets?.optionAssets,
  };
  const hash = input.candidateHash === true
    ? candidateHash(hashArgs)
    : contentHash(hashArgs);
  const node = await findNode(tx, input.competencyId);
  const duplicates = await duplicateFacts(tx, { questionId: input.questionId, contentHash: hash, stem: input.stem });
  const record = {
    ...runTechnicalValidation({
      questionId: input.questionId,
      question: {
        test: input.test,
        competency: node === null ? null : { id: node.id, tier: node.tier },
        stem: input.stem,
        stimulus: input.stimulus ?? null,
        options: input.options,
        answerKey: input.answerKey,
        explanation: input.explanation,
        stemAsset: input.assets?.stemAsset,
        optionAssets: input.assets?.optionAssets,
        needsVisual: input.needsVisual,
        visualSpec: input.visualSpec,
        provenance: input.provenance,
        difficultyAiInitial: input.difficultyAiInitial,
      },
      contentHash: hash,
      contentVersion: input.contentVersion,
      duplicates,
      blockNearDuplicate: input.candidateHash === true,
      explanationGates: input.explanationGates === true,
      validatedAt: nowIso(),
    }),
    // The run judges content only; the row it belongs to is the caller's fact, and `recordValidation` needs it.
    questionId: input.questionId,
  };
  if (input.candidateHash === true) {
    record.contentHash = contentHash(hashArgs);
  }
  if (input.persist !== false) await recordValidation(tx, record);
  return record;
}

/**
 * Write one already-computed record to `validation_record` in the caller's transaction. Split out so a caller
 * that must insert the `question` row first can record the same run afterwards.
 *
 * @param {import('pg').PoolClient} tx
 * @param {ReturnType<typeof runTechnicalValidation>} record
 * @returns {Promise<void>}
 */
export async function recordValidation(tx, record) {
  await insertValidation(tx, {
    id: `vr-${randomUUID()}`,
    questionId: record.questionId,
    contentVersion: record.contentVersion,
    contentHash: record.contentHash,
    result: record.result,
    // The stored layers carry the checks; the warnings ride beside them in the same JSON (V-09 etc.).
    layersJson: JSON.stringify({ layers: record.layers, warnings: record.warnings }),
    validatorVersion: record.validatorVersion,
    validatedAt: record.validatedAt,
  });
}
