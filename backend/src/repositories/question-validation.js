/**
 * One validation run against a stored question, shared by every path that writes content
 * (QUESTION_SPECIFICATION §5, AUD-95, 2026-11-14).
 *
 * The run is pure (`domain/question-validation.js`); this module only reads the facts it needs from
 * the database and writes the resulting `validation_record`. Callers own the transaction.
 */

import { randomUUID } from 'node:crypto';
import { nowIso } from '../db/ids.js';
import { contentHash, runTechnicalValidation } from '../domain/question-validation.js';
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
 * @param {string} input.difficultyAiInitial
 * @param {{kind: string}} input.provenance
 * @param {number} input.contentVersion
 * @param {boolean} [input.persist] write the record now (default `true`). `false` is for a candidate whose row does
 *   not exist yet: call `recordValidation` with the same record once the row is written, so its foreign key holds.
 * @returns {Promise<ReturnType<typeof runTechnicalValidation>>} the record (also written to `validation_record`)
 */
export async function validateAndRecord(tx, input) {
  const hash = contentHash({ stem: input.stem, options: input.options, explanation: input.explanation });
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
        provenance: input.provenance,
        difficultyAiInitial: input.difficultyAiInitial,
      },
      contentHash: hash,
      contentVersion: input.contentVersion,
      duplicates,
      validatedAt: nowIso(),
    }),
    // The run judges content only; the row it belongs to is the caller's fact, and `recordValidation` needs it.
    questionId: input.questionId,
  };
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
