/**
 * Reviewed generation contract v4: rationale-to-explanation composition,
 * canonical key, and visualSpec rendering. Pure domain tests.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeReviewedCandidate } from '../src/domain/question-candidate.js';
import { contentHash, runTechnicalValidation } from '../src/domain/question-validation.js';

const options = [
  { key: 'A', text: 'satu' },
  { key: 'B', text: 'dua' },
  { key: 'C', text: 'tiga' },
  { key: 'D', text: 'empat' },
  { key: 'E', text: 'lima' },
];
const key = {
  questionId: 'q1',
  scoringVersion: 1,
  optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 },
  unansweredScore: 0,
  maxScore: 5,
};

function candidate(extra = {}) {
  return {
    stem: 'Berapakah hasil penjumlahan?',
    needsVisual: false,
    options,
    answerKey: key,
    optionRationale: { A: 'salah', B: 'benar', C: 'salah', D: 'salah', E: 'salah' },
    ...extra,
  };
}

function validate(normalized, test = 'TIU') {
  return runTechnicalValidation({
    questionId: 'q1',
    question: {
      test,
      competency: { id: 'TIU.1', tier: 'VERIFIED' },
      stem: normalized.stem,
      options: normalized.options,
      answerKey: normalized.answerKey,
      explanation: normalized.explanation,
      provenance: { kind: 'ai_generated' },
      difficultyAiInitial: 'easy',
      needsVisual: normalized.needsVisual,
      visualSpec: normalized.visualSpec,
      stemAsset: normalized.assets?.stemAsset,
      optionAssets: normalized.assets?.optionAssets,
    },
    contentHash: contentHash({
      stem: normalized.stem,
      options: normalized.options,
      explanation: normalized.explanation,
      stemAsset: normalized.assets?.stemAsset,
      optionAssets: normalized.assets?.optionAssets,
    }),
    contentVersion: 1,
    duplicates: { exactMatch: 0, nearMatches: 0 },
    explanationGates: true,
    validatedAt: '2026-12-23T00:00:00.000Z',
  });
}

test('contract v4 composes one explanation from optionRationale and passes V-15', () => {
  const result = normalizeReviewedCandidate({ candidate: candidate(), test: 'TIU' });
  assert.equal(result.ok, true);
  assert.match(result.candidate.explanation, /^Kunci: B\./);
  assert.match(result.candidate.explanation, /"dua"/);
  assert.match(result.candidate.explanation, /"satu"/);
  assert.equal('explanation' in candidate(), false, 'the fixture itself has no free explanation');

  const record = validate(result.candidate);
  assert.equal(record.result, 'pass');
});

test('contract v4 refuses a missing rationale, a non-canonical key and an extra rationale key', () => {
  assert.equal(normalizeReviewedCandidate({ candidate: candidate({ optionRationale: undefined }), test: 'TIU' }).ok, false);
  assert.equal(normalizeReviewedCandidate({
    candidate: candidate({ answerKey: { optionScores: { A: 5, B: 5, C: 0, D: 0, E: 0 } } }),
    test: 'TIU',
  }).ok, false);
  assert.equal(normalizeReviewedCandidate({
    candidate: candidate({ optionRationale: { ...candidate().optionRationale, F: 'extra' } }),
    test: 'TIU',
  }).ok, false);
});

const TKP_KEY = {
  questionId: 'q1',
  scoringVersion: 1,
  optionScores: { A: 5, B: 4, C: 3, D: 2, E: 1 },
  unansweredScore: 0,
  maxScore: 5,
};
const TKP_RATIONALE = { A: 'a', B: 'b', C: 'c', D: 'd', E: 'e' };

function tkp(extra = {}) {
  return candidate({ answerKey: TKP_KEY, optionRationale: TKP_RATIONALE, ...extra });
}

test('contract v4 derives TKP key justifications from optionRationale', () => {
  const derived = normalizeReviewedCandidate({ candidate: tkp(), test: 'TKP' });
  assert.equal(derived.ok, true);
  assert.deepEqual(derived.candidate.answerKey.optionJustifications, TKP_RATIONALE);
  assert.equal(validate(derived.candidate, 'TKP').result, 'pass', 'V-13 accepts the derived key');

  const supplied = normalizeReviewedCandidate({
    candidate: tkp({ answerKey: { ...TKP_KEY, optionJustifications: { A: 'x', B: 'x', C: 'x', D: 'x', E: 'x' } } }),
    test: 'TKP',
  });
  assert.equal(supplied.ok, true);
  assert.deepEqual(supplied.candidate.answerKey.optionJustifications, TKP_RATIONALE, 'the rationale wins over key text the model wrote');
});

test('contract v4 refuses raw SVG, a free explanation and needsVisual without a spec', () => {
  assert.deepEqual(
    normalizeReviewedCandidate({
      candidate: candidate({ assets: { stemAsset: { kind: 'svg', markup: '<svg/>', alt: 'x' } } }),
      test: 'TIU',
    }).reason,
    'raw_svg_not_allowed',
  );
  assert.deepEqual(
    normalizeReviewedCandidate({
      candidate: candidate({ explanation: 'Kunci: A.' }),
      test: 'TIU',
    }).reason,
    'explanation_not_allowed',
  );
  assert.equal(normalizeReviewedCandidate({
    candidate: candidate({ needsVisual: true }),
    test: 'TIU',
  }).ok, false);
});

test('contract v4 renders a visualSpec and passes V-16/V-17', () => {
  const visual = candidate({
    stem: 'Lanjutkan pola gambar berikut.',
    needsVisual: true,
    visualSpec: {
      kind: 'shape_sequence',
      sequence: ['circle_empty', 'circle_half', 'circle_full', 'circle_half', 'circle_empty', 'circle_half'],
      options: {
        A: 'circle_full',
        B: 'circle_half',
        C: 'circle_empty',
        D: 'square_full',
        E: 'triangle_empty',
      },
      answer: 'B',
    },
    answerKey: key,
    options: [
      { key: 'A', text: 'satu' },
      { key: 'B', text: 'dua' },
      { key: 'C', text: 'tiga' },
      { key: 'D', text: 'empat' },
      { key: 'E', text: 'lima' },
    ],
  });
  const result = normalizeReviewedCandidate({ candidate: visual, test: 'TIU' });
  assert.equal(result.ok, true);
  assert.equal(result.candidate.needsVisual, true);
  assert.ok(result.candidate.assets.stemAsset.markup.includes('<svg'));
  assert.ok(result.candidate.assets.optionAssets[1].markup.includes('<svg'));

  const record = validate(result.candidate);
  assert.equal(record.result, 'pass');
  assert.ok(record.layers[0].checks.some((check) => check.id === 'V-17' && check.passed));
});

test('contract v4 refuses a visual answer that differs from the key', () => {
  const result = normalizeReviewedCandidate({
    candidate: candidate({
      needsVisual: true,
      visualSpec: {
        kind: 'shape_sequence',
        sequence: ['circle_empty', 'circle_half'],
        options: { A: 'circle_full', B: 'circle_half', C: 'circle_empty', D: 'square_full', E: 'triangle_empty' },
        answer: 'A',
      },
      answerKey: key,
    }),
    test: 'TIU',
  });
  assert.deepEqual(result, {
    ok: false,
    reason: 'visual_answer_mismatch',
    instructions: ['Nilai "answer" pada visualSpec harus sama dengan opsi berbobot tertinggi.'],
  });
});
