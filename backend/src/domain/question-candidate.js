/**
 * Reviewed generation candidate contract v4:
 *
 * - `optionRationale` is required for A–E; the explanation is assembled from it
 *   by the server, so the model never writes a second, contradictory prose
 *   explanation.
 * - A visual question carries a structured `visualSpec`; the server renders it.
 *   Raw SVG is not accepted on this contract.
 * - The candidate's key must be canonical before composition: the explanation
 *   names the same key the store will persist. `aiAnswerKey` normalises a
 *   non-canonical TWK/TIU key, so accepting one here would create a mismatch.
 *
 * Pure: no clock, database or provider. A refusal is returned, never repaired.
 */

import { renderVisualSpec, validateVisualSpec } from './visual-spec.js';

const OPTION_KEYS = Object.freeze(['A', 'B', 'C', 'D', 'E']);

/**
 * Read the candidate's key without trusting it. Only the canonical shape is
 * accepted, because the composed explanation is derived from it.
 * @param {string} test
 * @param {unknown} answerKey
 * @param {string[]} optionKeys
 * @returns {{ok: true, top: string, weights: Record<string, number>} | {ok: false, reason: string}}
 */
function canonicalKey(test, answerKey, optionKeys) {
  const scores = answerKey !== null && typeof answerKey === 'object' && !Array.isArray(answerKey)
    ? /** @type {{optionScores?: unknown}} */ (answerKey).optionScores
    : undefined;
  if (scores === null || typeof scores !== 'object' || Array.isArray(scores)) return { ok: false, reason: 'answer_key_shape' };
  const keys = Object.keys(scores);
  if (keys.length !== optionKeys.length || keys.some((key) => !optionKeys.includes(key))) {
    return { ok: false, reason: 'answer_key_options' };
  }
  const weights = /** @type {Record<string, number>} */ (scores);
  if (Object.values(weights).some((weight) => !Number.isSafeInteger(weight))) return { ok: false, reason: 'answer_key_weight' };

  if (test === 'TKP') {
    if (Object.values(weights).some((weight) => weight < 1 || weight > 5)) return { ok: false, reason: 'answer_key_weight' };
  } else {
    const top = Object.values(weights).filter((weight) => weight === 5).length;
    if (top !== 1 || Object.values(weights).some((weight) => weight !== 0 && weight !== 5)) {
      return { ok: false, reason: 'answer_key_shape' };
    }
  }

  const max = Math.max(...Object.values(weights));
  const tops = optionKeys.filter((key) => weights[key] === max);
  if (tops.length !== 1) return { ok: false, reason: 'answer_key_not_unique' };
  return { ok: true, top: tops[0], weights };
}

/**
 * Assemble the one explanation that is stored. The canonical `Kunci: X` line is
 * what V-15b reads; each option's own text is quoted so V-15c can verify it.
 * @param {object} input
 * @param {string} input.test
 * @param {{key: string, text: string}[]} input.options
 * @param {Record<string, number>} input.weights
 * @param {string} input.top
 * @param {Record<string, string>} input.rationale
 * @returns {string}
 */
export function composeExplanation({ test, options, weights, top, rationale }) {
  const byKey = new Map(options.map((option) => [option.key, option]));
  const topOption = byKey.get(top);
  const lines = [];
  if (test === 'TKP') {
    lines.push(`Kunci: ${top}. Opsi ${top} (bobot ${weights[top]}) paling tepat: "${topOption.text}" — ${rationale[top]}`);
    for (const option of options) {
      if (option.key === top) continue;
      lines.push(`Opsi ${option.key} (bobot ${weights[option.key]}): "${option.text}" — ${rationale[option.key]}`);
    }
  } else {
    lines.push(`Kunci: ${top}. Opsi ${top} tepat: "${topOption.text}" — ${rationale[top]}`);
    for (const option of options) {
      if (option.key === top) continue;
      lines.push(`Opsi ${option.key} tidak tepat: "${option.text}" — ${rationale[option.key]}`);
    }
  }
  return lines.join('\n');
}

/** Whether the candidate carries any raw SVG or asset field. */
function hasRawVisual(candidate, options) {
  if (candidate.stemAsset !== undefined || candidate.optionAssets !== undefined) return true;
  if (candidate.assets?.stemAsset !== undefined) return true;
  if (Array.isArray(candidate.assets?.optionAssets) && candidate.assets.optionAssets.some((asset) => asset !== null)) return true;
  if (Array.isArray(candidate.optionAssets) && candidate.optionAssets.some((asset) => asset !== null)) return true;
  return options.some((option) => option.asset !== undefined && option.asset !== null);
}

/**
 * Normalise one generated candidate for the reviewed v4 contract.
 *
 * @param {{candidate: object, test: string}} input
 * @returns {{ok: true, candidate: object} | {ok: false, reason: string, instructions: string[]}}
 */
export function normalizeReviewedCandidate({ candidate, test }) {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ok: false, reason: 'candidate_not_object', instructions: ['Kembalikan satu objek soal lengkap.'] };
  }
  const options = Array.isArray(candidate.options) ? candidate.options : [];
  const optionKeys = options.map((option) => option.key);
  const optionsOk = options.length === OPTION_KEYS.length
    && optionKeys.every((key, index) => key === OPTION_KEYS[index])
    && options.every((option) => typeof option.text === 'string' && option.text.trim() !== '');
  if (!optionsOk) {
    return { ok: false, reason: 'options_shape', instructions: ['Tulis tepat lima opsi A–E dengan teks tidak kosong.'] };
  }
  if (candidate.explanation !== undefined) {
    return { ok: false, reason: 'explanation_not_allowed', instructions: ['Jangan menulis "explanation"; server menyusunnya dari optionRationale.'] };
  }
  if (hasRawVisual(candidate, options)) {
    return { ok: false, reason: 'raw_svg_not_allowed', instructions: ['Kontrak v4 memakai visualSpec; jangan mengirim SVG atau asset mentah.'] };
  }

  const rationale = candidate.optionRationale;
  if (rationale === null || typeof rationale !== 'object' || Array.isArray(rationale)) {
    return { ok: false, reason: 'option_rationale_missing', instructions: ['Sertakan "optionRationale" untuk setiap opsi A–E.'] };
  }
  const rationaleKeys = Object.keys(rationale);
  if (rationaleKeys.length !== OPTION_KEYS.length || rationaleKeys.some((key) => !OPTION_KEYS.includes(key))) {
    return { ok: false, reason: 'option_rationale_keys', instructions: ['"optionRationale" harus memuat tepat A, B, C, D, E.'] };
  }
  if (OPTION_KEYS.some((key) => typeof rationale[key] !== 'string' || rationale[key].trim() === '')) {
    return { ok: false, reason: 'option_rationale_text', instructions: ['Setiap rationale opsi harus berupa teks tidak kosong.'] };
  }

  // A TKP key carries one justification per option, and `optionRationale` already
  // says why each option holds its weight. Deriving the key text from the
  // rationale keeps one source of truth: the generator writes `optionRationale`,
  // the server copies it into the key, and any key text the model supplied is
  // ignored for TKP.
  const suppliedKey = candidate.answerKey;
  const answerKey = test === 'TKP' && suppliedKey !== null && typeof suppliedKey === 'object' && !Array.isArray(suppliedKey)
    ? {
      ...suppliedKey,
      optionJustifications: Object.fromEntries(OPTION_KEYS.map((option) => [option, rationale[option]])),
    }
    : suppliedKey;

  const key = canonicalKey(test, answerKey, optionKeys);
  if (!key.ok) {
    return {
      ok: false,
      reason: key.reason,
      instructions: [test === 'TKP'
        ? 'Tulis bobot TKP 1–5 untuk setiap opsi, tepat satu opsi bernilai 5.'
        : 'Tulis tepat satu opsi bernilai 5 dan opsi lain 0.'],
    };
  }

  let assets;
  let visualSpec;
  let needsVisual = false;
  if (candidate.visualSpec !== undefined && candidate.visualSpec !== null) {
    const specCheck = validateVisualSpec(candidate.visualSpec);
    if (!specCheck.ok) {
      return { ok: false, reason: `visual_spec_${specCheck.reason}`, instructions: ['Gunakan visualSpec "shape_sequence" yang didukung; jangan menulis SVG bebas.'] };
    }
    if (candidate.visualSpec.answer !== key.top) {
      return { ok: false, reason: 'visual_answer_mismatch', instructions: ['Nilai "answer" pada visualSpec harus sama dengan opsi berbobot tertinggi.'] };
    }
    if (candidate.needsVisual === false) {
      return { ok: false, reason: 'needs_visual_conflict', instructions: ['Isi "needsVisual": true bila memakai visualSpec.'] };
    }
    const rendered = renderVisualSpec(candidate.visualSpec);
    assets = { stemAsset: rendered.stemAsset, optionAssets: rendered.optionAssets };
    visualSpec = candidate.visualSpec;
    needsVisual = true;
  } else {
    if (candidate.needsVisual === true) {
      return { ok: false, reason: 'needs_visual_without_spec', instructions: ['Sertakan visualSpec untuk soal yang membutuhkan gambar.'] };
    }
  }

  const cleanOptions = options.map((option) => {
    const { asset, ...rest } = option;
    void asset;
    return rest;
  });
  const explanation = composeExplanation({
    test,
    options: cleanOptions,
    weights: key.weights,
    top: key.top,
    rationale,
  });
  const normalized = { ...candidate, answerKey, options: cleanOptions, explanation, needsVisual };
  if (assets !== undefined) normalized.assets = assets;
  else delete normalized.assets;
  if (visualSpec !== undefined) normalized.visualSpec = visualSpec;
  else delete normalized.visualSpec;
  delete normalized.stemAsset;
  delete normalized.optionAssets;
  return { ok: true, candidate: normalized };
}
