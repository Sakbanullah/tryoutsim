/**
 * V-17: structured visual spec, deterministic renderer, and answer-leak check.
 * Pure domain tests; no database or provider.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateQuestionAssets } from '../src/domain/svg-asset.js';
import { renderVisualSpec, validateVisualSpec, visualSpecGate } from '../src/domain/visual-spec.js';

const key = { optionScores: { A: 5, B: 0, C: 0, D: 0, E: 0 } };

const spec = {
  kind: 'shape_sequence',
  sequence: ['circle_empty', 'circle_half', 'circle_full', 'circle_half', 'circle_empty', 'circle_half'],
  options: {
    A: 'circle_full',
    B: 'circle_half',
    C: 'circle_empty',
    D: 'square_full',
    E: 'triangle_empty',
  },
  answer: 'A',
};

test('visual spec: supported kind renders a valid stem and five option assets', () => {
  assert.deepEqual(validateVisualSpec(spec), { ok: true });
  const rendered = renderVisualSpec(spec);
  assert.equal(validateQuestionAssets(rendered).ok, true);
  assert.equal(rendered.optionAssets.length, 5);
  assert.match(rendered.stemAsset.markup, /viewBox="0 0 560 100"/);
  assert.doesNotMatch(rendered.stemAsset.markup, />\s*[A-E]\s*</, 'no option letter is drawn');
});

test('visual spec: unsupported kind, missing glyph and wrong option set are refused', () => {
  assert.deepEqual(validateVisualSpec({ ...spec, kind: 'free_svg' }), { ok: false, reason: 'unsupported_kind' });
  assert.deepEqual(validateVisualSpec({ ...spec, sequence: ['circle_empty'] }), { ok: false, reason: 'sequence_length' });
  assert.deepEqual(validateVisualSpec({ ...spec, sequence: ['star', 'circle_empty'] }), { ok: false, reason: 'sequence_glyph' });
  assert.deepEqual(validateVisualSpec({ ...spec, options: { A: 'circle_full' } }), { ok: false, reason: 'option_keys' });
  assert.deepEqual(validateVisualSpec({ ...spec, answer: 'F' }), { ok: false, reason: 'answer' });
});

test('renderer is deterministic and never reads answer', () => {
  const first = renderVisualSpec(spec);
  const second = renderVisualSpec({ ...spec, answer: 'B' });
  assert.deepEqual(first, second);
});

test('V-17 accepts rendered assets that agree with the spec and key', () => {
  const rendered = renderVisualSpec(spec);
  assert.deepEqual(
    visualSpecGate({ visualSpec: spec, test: 'TIU', key, assets: rendered }),
    { ok: true },
  );

  // JSONB does not preserve key order; V-17 must compare fields, not stringify order.
  const reordered = {
    stemAsset: { alt: rendered.stemAsset.alt, kind: 'svg', markup: rendered.stemAsset.markup },
    optionAssets: rendered.optionAssets.map((asset) => ({ markup: asset.markup, alt: asset.alt, kind: asset.kind })),
  };
  assert.deepEqual(
    visualSpecGate({ visualSpec: spec, test: 'TIU', key, assets: reordered }),
    { ok: true },
  );
});

test('V-17 refuses a spec answer that does not match the key', () => {
  const rendered = renderVisualSpec(spec);
  const keyB = { optionScores: { A: 0, B: 5, C: 0, D: 0, E: 0 } };
  assert.deepEqual(
    visualSpecGate({ visualSpec: spec, test: 'TIU', key: keyB, assets: rendered }),
    { ok: false, reason: 'answer_not_keyed' },
  );
  const tie = { optionScores: { A: 5, B: 5, C: 0, D: 0, E: 0 } };
  assert.deepEqual(
    visualSpecGate({ visualSpec: spec, test: 'TKP', key: tie, assets: rendered }),
    { ok: false, reason: 'answer_not_keyed' },
  );
});

test('V-17 refuses supplied assets that were not produced by the renderer', () => {
  const rendered = renderVisualSpec(spec);
  const tampered = { ...rendered, stemAsset: { ...rendered.stemAsset, alt: 'different' } };
  assert.deepEqual(
    visualSpecGate({ visualSpec: spec, test: 'TIU', key, assets: tampered }),
    { ok: false, reason: 'assets_do_not_match_spec' },
  );
});
