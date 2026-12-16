/**
 * V-14: inline SVG asset structural allowlist (QUESTION_SVG_ASSET_SPECIFICATION §4).
 * Pure-domain tests; no database or provider.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateQuestionAssets, validateSvgAsset } from '../src/domain/svg-asset.js';
import { parseAssetJson, serializeAssets, toQuestion } from '../src/repositories/question.js';

const svg = (body = '<rect x="0" y="0" width="10" height="10"/>') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`;

test('svg asset: a documented rectangle passes', () => {
  assert.deepEqual(validateSvgAsset({ kind: 'svg', markup: svg(), alt: 'A rectangle' }), { ok: true });
});

test('svg asset: script, handlers, external refs and forbidden elements are rejected', () => {
  const cases = [
    svg('<script/>'),
    svg('<rect onclick="alert(1)"/>'),
    svg('<a href="https://example.com"/>'),
    svg('<foreignObject/>'),
    svg('<image href="https://example.com/x.png"/>'),
    svg('<rect style="fill:red"/>'),
  ];
  for (const markup of cases) {
    assert.equal(validateSvgAsset({ kind: 'svg', markup, alt: 'x' }).ok, false, markup);
  }
});

test('svg asset: malformed markup, comments and missing root fields are rejected', () => {
  assert.equal(validateSvgAsset({ kind: 'svg', markup: '<svg>', alt: 'x' }).ok, false);
  assert.equal(validateSvgAsset({ kind: 'svg', markup: `<!--x-->${svg()}`, alt: 'x' }).ok, false);
  assert.equal(validateSvgAsset({ kind: 'svg', markup: '<svg viewBox="0 0 1 1"></svg>', alt: 'x' }).ok, false);
  assert.equal(validateSvgAsset({ kind: 'svg', markup: svg(), alt: '   ' }).ok, false);
});

test('svg asset: option assets are validated independently', () => {
  const bad = { kind: 'svg', markup: svg('<script/>'), alt: 'bad' };
  assert.equal(validateQuestionAssets({ optionAssets: [undefined, bad] }).ok, false);
  assert.equal(validateQuestionAssets({ optionAssets: [undefined, { kind: 'svg', markup: svg(), alt: 'A' }] }).ok, true);
});

test('asset bundle: old rows are undefined and new rows round-trip', () => {
  assert.equal(parseAssetJson(null), undefined);
  assert.equal(serializeAssets(undefined), null);
  const bundle = { stemAsset: { kind: 'svg', markup: svg(), alt: 'A' }, optionAssets: [null, null] };
  assert.deepEqual(parseAssetJson(serializeAssets(bundle)), {
    stemAsset: bundle.stemAsset,
    optionAssets: [null, null],
  });

  const question = toQuestion({
    id: 'q1', test: 'TIU', competencyId: 'TIU.1', stimulus: '', stem: 'x',
    optionsJson: '[]', answerKeyJson: '{}', explanation: 'y', assetJson: serializeAssets(bundle),
    difficultyAiInitial: 'medium', empiricalDifficultyJson: null, lifecycle: 'active',
    dynamicEligible: 1, answerKeyValidatedAt: null, quarantinedReason: null,
    provenanceJson: '{}', contentHash: 'h', taxonomyVersion: '', contentVersion: 1,
  });
  assert.deepEqual(question.assets.stemAsset, bundle.stemAsset);
});
