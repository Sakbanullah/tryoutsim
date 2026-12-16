/**
 * `/questions`, `/materials`, `/taxonomy` request contract (no database).
 *
 * The routes themselves need PostgreSQL; what is checkable without it — the body parsers, which
 * decide every `400` before a query runs — is what these tests exercise. A refusal here is the one
 * a user sees, so the assertions are on the error code and the offending path.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCreateBody } from '../src/routes/questions.js';
import { parseMaterialBody } from '../src/routes/materials.js';
import { isActivatable, isEligible } from '../src/domain/question-lifecycle.js';
import { validateMaterial, failedChecks } from '../src/domain/material-lifecycle.js';
import { validateAnswerKey } from '../src/domain/scoring-key.js';
import { assetBundleFrom } from '../src/domain/svg-asset.js';

/** Assert a parser threw `VALIDATION_FAILED` naming `path`. */
const rejects = (fn, path) => {
  assert.throws(fn, (error) => {
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.ok(error.details.fields.some((field) => field.path === path), `expected a failure on ${path}`);
    return true;
  });
};

const VALID_QUESTION = {
  test: 'TIU',
  competencyId: 'TIU.1',
  stem: 'Which number continues the sequence?',
  options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }, { key: 'C', text: '3' }, { key: 'D', text: '4' }],
  answerKey: { optionScores: { A: 0, B: 0, C: 0, D: 5 }, maxScore: 5 },
  explanation: 'The sequence doubles.',
  difficultyAiInitial: 'medium',
};

test('question create: a documented body is accepted unchanged', () => {
  const parsed = parseCreateBody(VALID_QUESTION);
  assert.equal(parsed.test, 'TIU');
  assert.equal(parsed.stimulus, null, 'an absent optional field is null, not undefined');
  assert.equal(parsed.options.length, 4);
});

test('question create: every field rule names its own path', () => {
  rejects(() => parseCreateBody({ ...VALID_QUESTION, test: 'XYZ' }), 'test');
  rejects(() => parseCreateBody({ ...VALID_QUESTION, difficultyAiInitial: 'harder' }), 'difficultyAiInitial');
  rejects(() => parseCreateBody({ ...VALID_QUESTION, options: [] }), 'options');
  rejects(() => parseCreateBody({ ...VALID_QUESTION, stem: '' }), 'stem');
  rejects(() => parseCreateBody({ ...VALID_QUESTION, competencyId: '' }), 'competencyId');
});

test('question create: server-owned fields cannot be supplied', () => {
  for (const field of ['lifecycle', 'dynamicEligible', 'contentHash', 'provenance']) {
    rejects(() => parseCreateBody({ ...VALID_QUESTION, [field]: 'x' }), field);
  }
});

test('question create: valid stem and option SVG assets are accepted; unsafe markup is refused', () => {
  const markup = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
  const asset = { kind: 'svg', markup, alt: 'A square' };
  const parsed = parseCreateBody({
    ...VALID_QUESTION,
    assets: { stemAsset: asset },
    options: VALID_QUESTION.options.map((option, index) => index === 0 ? { ...option, asset } : option),
  });
  assert.deepEqual(parsed.assets.stemAsset, asset);
  assert.deepEqual(parsed.assets.optionAssets[0], asset);

  rejects(() => parseCreateBody({
    ...VALID_QUESTION,
    assets: { stemAsset: { ...asset, markup: markup.replace('<rect', '<script/> <rect') } },
  }), 'assets.stemAsset');
});

test('asset bundle: option assets are taken from options when no explicit bundle is sent', () => {
  const asset = { kind: 'svg', markup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><circle r="1"/></svg>', alt: 'A dot' };
  const bundle = assetBundleFrom({ options: [{ key: 'A', text: 'A', asset }, { key: 'B', text: 'B' }] });
  assert.deepEqual(bundle, { optionAssets: [asset, null] });
});

test('question create: all failures come back in one response', () => {
  assert.throws(() => parseCreateBody({ test: 'XYZ', stem: '' }), (error) => {
    const paths = error.details.fields.map((field) => field.path);
    for (const path of ['test', 'stem', 'competencyId', 'options', 'explanation', 'difficultyAiInitial']) {
      assert.ok(paths.includes(path), path);
    }
    return true;
  });
});

/** A valid key for each test, as the route's own server-owned fields make it (questionId, scoringVersion filled). */
const KEYS = {
  TWK: { questionId: 'q1', scoringVersion: 1, optionScores: { A: 0, B: 0, C: 0, D: 5, E: 0 }, maxScore: 5 },
  TIU: { questionId: 'q1', scoringVersion: 1, optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 }, maxScore: 5 },
  TKP: {
    questionId: 'q1', scoringVersion: 1, optionScores: { A: 5, B: 4, C: 3, D: 2, E: 1 }, maxScore: 5,
    optionJustifications: { A: 'a', B: 'b', C: 'c', D: 'd', E: 'e' },
  },
};
const keyOf = (test, answerKey) => validateAnswerKey({ questionId: 'q1', test, optionKeys: ['A', 'B', 'C', 'D', 'E'], answerKey });

test('answer key: a documented TWK, TIU and TKP key is accepted; unansweredScore is server-owned (0)', () => {
  for (const test of ['TWK', 'TIU']) {
    // The authoring body carries no unansweredScore; the route stores 0.
    const key = keyOf(test, KEYS[test]);
    assert.equal(key.unansweredScore, 0);
    assert.equal(key.optionJustifications, null, 'a TWK/TIU key carries no justifications');
  }
  assert.deepEqual(keyOf('TKP', KEYS.TKP).optionScores, { A: 5, B: 4, C: 3, D: 2, E: 1 });
  // §3.2 documents {A:5, B:3, C:2, D:1, E:1} as equally valid: weights need not be powers of two.
  assert.equal(keyOf('TKP', { ...KEYS.TKP, optionScores: { A: 5, B: 3, C: 2, D: 1, E: 1 } }).optionScores.B, 3);
  assert.equal(keyOf('TKP', { ...KEYS.TKP, optionScores: { A: 1, B: 2, C: 3, D: 4, E: 5 } }).optionScores.C, 3);
});

test('answer key: out-of-range scores, a wrong maximum and an invalid shape are refused', () => {
  // A supplied unansweredScore is still checked, never overwritten.
  assert.throws(() => keyOf('TWK', { ...KEYS.TWK, unansweredScore: 1 }), (error) => error.details.fields.some((f) => f.rule === 'sc_unanswered'));
  // SC-03: maxScore is the keyed weight.
  assert.throws(() => keyOf('TWK', { ...KEYS.TWK, maxScore: 3 }), (error) => error.details.fields.some((f) => f.rule === 'sc_keyed_count'));
  // SC-04: one keyed option at maxScore, the rest 0.
  assert.throws(() => keyOf('TIU', { ...KEYS.TIU, optionScores: { A: 5, B: 5, C: 0, D: 0, E: 0 } }), (error) => error.details.fields.some((f) => f.rule === 'sc_keyed_count'));
  assert.throws(() => keyOf('TIU', { ...KEYS.TIU, optionScores: { A: 5, B: 1, C: 0, D: 0, E: 0 } }), (error) => error.details.fields.some((f) => f.rule === 'sc_distractor_weight'));
  // SC-01: every option is named.
  assert.throws(() => keyOf('TWK', { ...KEYS.TWK, optionScores: { A: 0, B: 0, C: 0, D: 5 } }), (error) => error.details.fields.some((f) => f.rule === 'sc_option_mismatch'));
  // A negative or fractional weight is not a weight.
  assert.throws(() => keyOf('TKP', { ...KEYS.TKP, optionScores: { A: 5, B: 4, C: 3, D: 2, E: -1 } }), (error) => error.details.fields.some((f) => f.rule === 'sc_weight'));
  assert.throws(() => keyOf('TKP', { ...KEYS.TKP, optionScores: { A: 5, B: 4, C: 3, D: 2, E: 1.5 } }), (error) => error.details.fields.some((f) => f.rule === 'sc_weight'));
  // V-13: a TKP key needs one justification per option; a TWK key may carry none.
  assert.throws(() => keyOf('TKP', { ...KEYS.TKP, optionJustifications: undefined }), (error) => error.details.fields.some((f) => f.rule === 'first_mismatch'));
  assert.throws(() => keyOf('TWK', { ...KEYS.TWK, optionJustifications: { A: 'a', B: 'b', C: 'c', D: 'd', E: 'e' } }), (error) => error.details.fields.some((f) => f.rule === 'first_mismatch'));
});

const VALID_MATERIAL = {
  title: 'Deret dan pola bilangan',
  contentType: 'factual',
  scope: { kind: 'competency', competencyId: 'TIU.1' },
  provenance: { kind: 'manual' },
  sources: [{ document: 'Permenpan', number: '1/2026', tier: 'VERIFIED-2026' }],
  body: 'Pola bilangan adalah susunan yang mengikuti aturan tertentu.',
};

test('material create: a documented body is accepted; a free scope needs no competency', () => {
  assert.equal(parseMaterialBody(VALID_MATERIAL, { requireAll: true }).title, VALID_MATERIAL.title);
  assert.equal(parseMaterialBody({ ...VALID_MATERIAL, scope: { kind: 'free' } }, { requireAll: true }).scope.kind, 'free');
});

test('material create: scope and provenance enums, and the sourced-type rule', () => {
  rejects(() => parseMaterialBody({ ...VALID_MATERIAL, scope: { kind: 'subject' } }, { requireAll: true }), 'scope');
  rejects(() => parseMaterialBody({ ...VALID_MATERIAL, scope: { kind: 'domain' } }, { requireAll: true }), 'scope.competencyId');
  rejects(() => parseMaterialBody({ ...VALID_MATERIAL, provenance: { kind: 'ai' } }, { requireAll: true }), 'provenance.kind');
  rejects(() => parseMaterialBody({ ...VALID_MATERIAL, contentType: 'unknown' }, { requireAll: true }), 'contentType');
});

test('material edit: partial bodies are accepted, an empty one is not', () => {
  assert.deepEqual(Object.keys(parseMaterialBody({ title: 'Baru' }, { requireAll: false })), ['title']);
  rejects(() => parseMaterialBody({}, { requireAll: false }), '');
});

test('material approval: M-03 requires a source for a sourced content type only', () => {
  const noSources = { ...VALID_MATERIAL, sources: [] };
  assert.deepEqual(failedChecks(validateMaterial(noSources, { exists: true, deprecated: false })), ['M-03']);
  assert.deepEqual(
    failedChecks(validateMaterial({ ...noSources, contentType: 'conceptual', scope: { kind: 'free' } }, null)),
    [],
    'a conceptual material needs no source and no taxonomy node',
  );
});

test('material approval: a deprecated scope and an official-claim string are refused', () => {
  assert.ok(failedChecks(validateMaterial(VALID_MATERIAL, { exists: true, deprecated: true })).includes('M-02'));
  const claim = { ...VALID_MATERIAL, provenance: { kind: 'ai_drafted' }, title: 'Materi resmi CPNS' };
  assert.ok(failedChecks(validateMaterial(claim, { exists: true, deprecated: false })).includes('M-05'));
});

test('activation gate: every legacy state is activatable; active, rejected and archived are not (AUD-95)', () => {
  for (const lifecycle of ['draft', 'ai_validated', 'human_reviewed', 'quarantined']) {
    assert.equal(isActivatable(lifecycle), true, lifecycle);
  }
  for (const lifecycle of ['active', 'rejected', 'archived']) {
    assert.equal(isActivatable(lifecycle), false, lifecycle);
  }
});

test('eligibility: active plus a passing record for the content stored now, and nothing else (AUD-95)', () => {
  const active = { lifecycle: 'active', contentHash: 'h', contentVersion: 2 };
  assert.equal(isEligible(active, { result: 'pass', contentHash: 'h', contentVersion: 2 }), true);
  assert.equal(isEligible(active, null), false, 'no validation record means not eligible');
  assert.equal(isEligible(active, { result: 'fail', contentHash: 'h', contentVersion: 2 }), false);
  assert.equal(isEligible(active, { result: 'pass', contentHash: 'old', contentVersion: 2 }), false, 'a record for other content');
  assert.equal(isEligible(active, { result: 'pass', contentHash: 'h', contentVersion: 1 }), false, 'a record for an older version');
  assert.equal(isEligible({ ...active, lifecycle: 'quarantined' }, { result: 'pass', contentHash: 'h', contentVersion: 2 }), false);
});
