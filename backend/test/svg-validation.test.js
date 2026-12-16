/**
 * Asset-aware content hash and V-14 in the shared validation run (AUD-107).
 * Pure-domain tests; no database or provider.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VALIDATOR_VERSION,
  candidateHash,
  contentHash,
  runTechnicalValidation,
} from '../src/domain/question-validation.js';

const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const asset = { kind: 'svg', markup: svgMarkup, alt: 'A square' };

const base = {
  test: 'TIU',
  competency: { id: 'TIU.1', tier: 'VERIFIED' },
  stem: 'Pilih gambar yang sesuai.',
  options: ['A', 'B', 'C', 'D', 'E'].map((key) => ({ key, text: key })),
  answerKey: {
    questionId: 'q1', scoringVersion: 1, optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 }, maxScore: 5,
  },
  explanation: 'A is correct.',
  provenance: { kind: 'ai_generated' },
  difficultyAiInitial: 'medium',
};

test('content hash: asset-less questions keep the historical three-field hash', () => {
  const legacy = contentHash({ stem: 'x', options: [1], explanation: 'y' });
  assert.equal(legacy, contentHash({ stem: 'x', options: [1], explanation: 'y', stemAsset: null, optionAssets: [null] }));
});

test('content hash: adding or changing a stem asset changes the hash', () => {
  const plain = contentHash({ stem: base.stem, options: base.options, explanation: base.explanation });
  const withAsset = contentHash({ ...base, stemAsset: asset });
  const changed = contentHash({ ...base, stemAsset: { ...asset, alt: 'Different' } });
  assert.notEqual(plain, withAsset);
  assert.notEqual(withAsset, changed);
  assert.notEqual(candidateHash({ ...base, stemAsset: asset }), candidateHash({ ...base, stemAsset: { ...asset, alt: 'Different' } }));
});

test('V-14: a valid stem asset passes and an unsafe option asset blocks', () => {
  const valid = runTechnicalValidation({
    questionId: 'q1',
    question: { ...base, stemAsset: asset },
    contentHash: contentHash({ ...base, stemAsset: asset }),
    contentVersion: 1,
    duplicates: { exactMatch: 0, nearMatches: 0 },
    validatedAt: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(valid.result, 'pass');
  assert.equal(valid.validatorVersion, VALIDATOR_VERSION);
  assert.ok(valid.layers[0].checks.some((c) => c.id === 'V-14' && c.passed));

  const unsafe = { ...asset, markup: svgMarkup.replace('<rect', '<script/> <rect') };
  const failed = runTechnicalValidation({
    questionId: 'q2',
    question: { ...base, optionAssets: [null, unsafe] },
    contentHash: contentHash({ ...base, optionAssets: [null, unsafe] }),
    contentVersion: 1,
    duplicates: { exactMatch: 0, nearMatches: 0 },
    validatedAt: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(failed.result, 'fail');
  assert.ok(failed.layers[0].checks.some((c) => c.id === 'V-14' && !c.passed));
});
