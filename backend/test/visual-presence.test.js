/**
 * V-16: a question that points at an illustration must carry one; a
 * self-contained symbol sequence does not (D-2). Pure domain tests.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mentionsVisual, visualPresenceCheck } from '../src/domain/visual-presence.js';

const asset = {
  kind: 'svg',
  markup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>',
  alt: 'kotak',
};

test('V-16 refuses a stem that references a missing image', () => {
  for (const stem of [
    'Perhatikan gambar berikut. Pola manakah yang tepat?',
    'Amati ilustrasi di bawah ini.',
    'Lihat pola gambar pada [gambar 1].',
    'Pilih jaring-jaring yang benar.',
    'Perhatikan grafik berikut.',
  ]) {
    assert.equal(mentionsVisual(stem), true, stem);
    assert.deepEqual(visualPresenceCheck({ stem }), { ok: false, reason: 'stem_references_missing_asset' }, stem);
  }
});

test('V-16 refuses an explicit needsVisual without any asset', () => {
  assert.deepEqual(
    visualPresenceCheck({ stem: 'Pilih bentuk berikutnya.', needsVisual: true }),
    { ok: false, reason: 'needs_visual_without_asset' },
  );
});

test('V-16 accepts a referenced image when a stem or option asset exists', () => {
  assert.deepEqual(visualPresenceCheck({ stem: 'Perhatikan gambar berikut.', stemAsset: asset }), { ok: true });
  assert.deepEqual(
    visualPresenceCheck({ stem: 'Perhatikan gambar berikut.', optionAssets: [null, asset] }),
    { ok: true },
  );
});

test('V-16 accepts a self-contained symbol sequence (D-2)', () => {
  assert.deepEqual(visualPresenceCheck({ stem: 'Lanjutkan pola: ○ ● ○ ● …' }), { ok: true });
});

test('V-16 does not match the verb menggambarkan', () => {
  assert.equal(mentionsVisual('Peristiwa itu menggambarkan kerja sama warga.'), false);
});
