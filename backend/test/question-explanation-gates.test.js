/**
 * V-15a/b/c: self-correction, key-claim and keyed-option-text gates. Pure
 * domain tests; no database or provider.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explanationConsistency } from '../src/domain/question-explanation.js';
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

function validate(explanation, extra = {}) {
  const question = {
    test: 'TIU',
    competency: { id: 'TIU.1', tier: 'VERIFIED' },
    stem: 'Berapakah hasil penjumlahan?',
    options,
    answerKey: key,
    explanation,
    provenance: { kind: 'ai_generated' },
    difficultyAiInitial: 'easy',
    ...extra,
  };
  return runTechnicalValidation({
    questionId: 'q1',
    question,
    contentHash: contentHash(question),
    contentVersion: 1,
    duplicates: { exactMatch: 0, nearMatches: 0 },
    explanationGates: true,
    validatedAt: '2026-12-23T00:00:00.000Z',
  });
}

test('V-15 passes a canonical key line plus the keyed option text', () => {
  const record = validate('Kunci: B. Opsi B tepat: "dua" — hasil penjumlahan. Opsi A tidak tepat: "satu".');
  assert.equal(record.result, 'pass');
  for (const id of ['V-15a', 'V-15b', 'V-15c']) {
    assert.ok(record.layers[0].checks.some((check) => check.id === id && check.passed), id);
  }
});

test('V-15a refuses a self-correction marker, including a leading apology', () => {
  for (const explanation of [
    'Maaf, kunci seharusnya B. Opsi B tepat: "dua".',
    'Kunci: B. Opsi B tepat: "dua". Perbaiki kunci menjadi A.',
    'Kunci: B. Opsi B tepat: "dua". Koreksi: jawaban sebelumnya salah.',
    'Kunci: B. Opsi B tepat: "dua". Seharusnya A.',
  ]) {
    const record = validate(explanation);
    assert.equal(record.result, 'fail', explanation);
    assert.ok(record.layers[0].checks.some((check) => check.id === 'V-15a' && !check.passed), explanation);
  }
});

test('V-15a does not flag ordinary repair vocabulary', () => {
  const consistency = explanationConsistency({
    test: 'TWK',
    explanation: 'Rencana perbaikan layanan harus tetap berorientasi pada warga. Kunci: A. "Rencana perbaikan layanan"',
    options,
    key: { optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 } },
    requireKeyClaim: true,
  });
  assert.equal(consistency.selfCorrection, null);
});

test('V-15b refuses conflicting key claims and a zero-claim explanation under the v4 contract', () => {
  const conflicting = validate('Kunci: B. Opsi A paling tepat: "satu". Opsi B tepat: "dua".');
  assert.ok(conflicting.layers[0].checks.some((check) => check.id === 'V-15b' && !check.passed));

  const noClaim = explanationConsistency({
    test: 'TIU',
    explanation: 'Opsi B berisi "dua".',
    options,
    key,
    requireKeyClaim: true,
  });
  assert.equal(noClaim.claimOk, false);
  assert.equal(noClaim.textOk, true, 'the option text is still present');
});

test('V-15c refuses an explanation that names the key but not its option text', () => {
  const record = validate('Kunci: B. Opsi yang tepat adalah pilihan kedua.');
  assert.ok(record.layers[0].checks.some((check) => check.id === 'V-15c' && !check.passed));
});

test('V-15c ignores case, punctuation and a multi-word spacing variant', () => {
  const consistency = explanationConsistency({
    test: 'TIU',
    explanation: 'Kunci: B. Opsi B tepat: "Rp360.000" adalah harga akhir.',
    options: [
      { key: 'A', text: 'Rp 300.000' },
      { key: 'B', text: 'Rp 360.000' },
      { key: 'C', text: 'Rp 400.000' },
      { key: 'D', text: 'Rp 500.000' },
      { key: 'E', text: 'Rp 600.000' },
    ],
    key,
    requireKeyClaim: true,
  });
  assert.equal(consistency.claimOk, true);
  assert.equal(consistency.textOk, true);
});

test('V-15c uses the top TKP weight and refuses a non-top claim', () => {
  const tkpKey = {
    optionScores: { A: 5, B: 4, C: 3, D: 2, E: 1 },
    optionJustifications: { A: 'a', B: 'b', C: 'c', D: 'd', E: 'e' },
  };
  const good = explanationConsistency({
    test: 'TKP',
    explanation: 'Kunci: A. Opsi A (bobot 5) paling tepat: "satu".',
    options,
    key: tkpKey,
    requireKeyClaim: true,
  });
  assert.equal(good.claimOk, true);
  assert.equal(good.textOk, true);

  const wrongClaim = explanationConsistency({
    test: 'TKP',
    explanation: 'Kunci: B. Opsi B (bobot 4): "dua".',
    options,
    key: tkpKey,
    requireKeyClaim: true,
  });
  assert.equal(wrongClaim.claimOk, false);
  assert.equal(wrongClaim.textOk, false);
});
