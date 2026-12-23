/**
 * Structured figural visual specification and its code renderer (V-17,
 * QUESTION_SVG_ASSET_SPECIFICATION §3/§8).
 *
 * The generator may only describe a visual from an explicit, closed vocabulary;
 * the server renders the SVG. Free-form SVG is not accepted on the reviewed v4
 * contract, so a hallucinated geometry cannot reach the bank.
 *
 * Supported kind: `shape_sequence` — a finite shape series with one unknown
 * cell and one glyph per option. Other kinds are refused, not approximated.
 */

const OPTION_KEYS = Object.freeze(['A', 'B', 'C', 'D', 'E']);

/** Glyph vocabulary. Adding one here is an explicit contract change with a fixture. */
const GLYPH_LABELS = Object.freeze({
  circle_empty: 'lingkaran kosong',
  circle_half: 'lingkaran setengah penuh',
  circle_full: 'lingkaran penuh',
  square_empty: 'persegi kosong',
  square_full: 'persegi penuh',
  triangle_empty: 'segitiga kosong',
  triangle_full: 'segitiga penuh',
  arrow_up: 'panah ke atas',
  arrow_right: 'panah ke kanan',
  arrow_down: 'panah ke bawah',
  arrow_left: 'panah ke kiri',
});

const GLYPHS = Object.freeze(Object.keys(GLYPH_LABELS));
const SUPPORTED_VISUAL_KINDS = Object.freeze(['shape_sequence']);
const MAX_SEQUENCE = 10;

/**
 * Draw one glyph centred in a square cell.
 * @param {string} glyph
 * @param {number} x cell top-left
 * @param {number} y cell top-left
 * @param {number} size cell size
 * @returns {string}
 */
function renderGlyph(glyph, x, y, size) {
  const cx = x + size / 2;
  const cy = y + size / 2;
  const r = size * 0.32;
  const half = size * 0.28;
  const stroke = 'fill="none" stroke="currentColor" stroke-width="3"';
  switch (glyph) {
    case 'circle_empty':
      return `<circle cx="${cx}" cy="${cy}" r="${r}" ${stroke}/>`;
    case 'circle_full':
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor"/>`;
    case 'circle_half':
      return `<circle cx="${cx}" cy="${cy}" r="${r}" ${stroke}/>`
        + `<path d="M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx} ${cy + r} Z" fill="currentColor"/>`;
    case 'square_empty':
      return `<rect x="${cx - half}" y="${cy - half}" width="${half * 2}" height="${half * 2}" ${stroke}/>`;
    case 'square_full':
      return `<rect x="${cx - half}" y="${cy - half}" width="${half * 2}" height="${half * 2}" fill="currentColor"/>`;
    case 'triangle_empty':
      return `<polygon points="${cx},${cy - half} ${cx + half},${cy + half} ${cx - half},${cy + half}" ${stroke}/>`;
    case 'triangle_full':
      return `<polygon points="${cx},${cy - half} ${cx + half},${cy + half} ${cx - half},${cy + half}" fill="currentColor"/>`;
    case 'arrow_up':
      return `<path d="M ${cx} ${cy + half} L ${cx} ${cy - half} M ${cx - half * 0.7} ${cy - half * 0.3} L ${cx} ${cy - half} L ${cx + half * 0.7} ${cy - half * 0.3}" ${stroke}/>`;
    case 'arrow_right':
      return `<path d="M ${cx - half} ${cy} L ${cx + half} ${cy} M ${cx + half * 0.3} ${cy - half * 0.7} L ${cx + half} ${cy} L ${cx + half * 0.3} ${cy + half * 0.7}" ${stroke}/>`;
    case 'arrow_down':
      return `<path d="M ${cx} ${cy - half} L ${cx} ${cy + half} M ${cx - half * 0.7} ${cy + half * 0.3} L ${cx} ${cy + half} L ${cx + half * 0.7} ${cy + half * 0.3}" ${stroke}/>`;
    case 'arrow_left':
      return `<path d="M ${cx + half} ${cy} L ${cx - half} ${cy} M ${cx - half * 0.3} ${cy - half * 0.7} L ${cx - half} ${cy} L ${cx - half * 0.3} ${cy + half * 0.7}" ${stroke}/>`;
    default:
      throw new Error(`Unsupported glyph: ${glyph}`);
  }
}

/**
 * Wrap a body in the one root the asset validator accepts.
 * @param {string} viewBox
 * @param {string} body
 * @returns {string}
 */
function svg(viewBox, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`;
}

/**
 * Validate a visual spec against the supported vocabulary.
 * @param {unknown} spec
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function validateVisualSpec(spec) {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) return { ok: false, reason: 'spec_not_object' };
  if (!SUPPORTED_VISUAL_KINDS.includes(spec.kind)) return { ok: false, reason: 'unsupported_kind' };
  if (!Array.isArray(spec.sequence) || spec.sequence.length < 2 || spec.sequence.length > MAX_SEQUENCE) {
    return { ok: false, reason: 'sequence_length' };
  }
  if (spec.sequence.some((glyph) => typeof glyph !== 'string' || !GLYPHS.includes(glyph))) {
    return { ok: false, reason: 'sequence_glyph' };
  }
  const options = spec.options;
  if (options === null || typeof options !== 'object' || Array.isArray(options)) return { ok: false, reason: 'options_not_object' };
  const keys = Object.keys(options);
  if (keys.length !== OPTION_KEYS.length || keys.some((key) => !OPTION_KEYS.includes(key))) {
    return { ok: false, reason: 'option_keys' };
  }
  if (OPTION_KEYS.some((key) => typeof options[key] !== 'string' || !GLYPHS.includes(options[key]))) {
    return { ok: false, reason: 'option_glyph' };
  }
  if (typeof spec.answer !== 'string' || !OPTION_KEYS.includes(spec.answer)) return { ok: false, reason: 'answer' };
  return { ok: true };
}

/**
 * Render a valid spec into a stem asset and five option assets. The `answer`
 * field is never read; V-17 checks that changing it does not change the markup.
 * @param {object} spec
 * @returns {{stemAsset: {kind: 'svg', markup: string, alt: string}, optionAssets: {kind: 'svg', markup: string, alt: string}[]}}
 * @throws {Error} when the spec is outside the supported vocabulary
 */
export function renderVisualSpec(spec) {
  const validation = validateVisualSpec(spec);
  if (!validation.ok) throw new Error(`Invalid visualSpec: ${validation.reason}`);
  const cell = 80;
  const size = 56;
  const cells = [...spec.sequence, null];
  const width = cells.length * cell;
  const stemBody = cells.map((glyph, index) => {
    const x = index * cell + (cell - size) / 2;
    const y = (100 - size) / 2;
    if (glyph === null) {
      return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="8" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="6 6"/>`;
    }
    return renderGlyph(glyph, x, y, size);
  }).join('');
  const stemAsset = {
    kind: 'svg',
    markup: svg(`0 0 ${width} 100`, stemBody),
    alt: `Deret ${spec.sequence.length} bentuk; satu bentuk berikutnya ditanyakan.`,
  };
  const optionAssets = OPTION_KEYS.map((key) => {
    const glyph = spec.options[key];
    return {
      kind: 'svg',
      markup: svg(`0 0 ${cell} ${cell}`, renderGlyph(glyph, (cell - size) / 2, (cell - size) / 2, size)),
      alt: `Pilihan gambar ${GLYPH_LABELS[glyph]}.`,
    };
  });
  return { stemAsset, optionAssets };
}

/** The options carrying the maximum weight; a TKP tie yields more than one. */
function topKeys(test, key) {
  const scores = key?.optionScores;
  if (scores === null || typeof scores !== 'object') return [];
  const entries = Object.entries(scores).filter(([, weight]) => Number.isSafeInteger(weight));
  if (entries.length === 0) return [];
  const max = Math.max(...entries.map(([, weight]) => Number(weight)));
  return entries.filter(([, weight]) => Number(weight) === max).map(([option]) => option);
}

/** Compare the two rendered bundles by asset fields, not JSON key order. */
function sameAssets(left, right) {
  /** @param {any} asset */
  const canonical = (asset) => (asset === null || asset === undefined
    ? null
    : { kind: asset.kind, markup: asset.markup, alt: asset.alt });
  return JSON.stringify(canonical(left.stemAsset)) === JSON.stringify(canonical(right.stemAsset))
    && left.optionAssets.length === right.optionAssets.length
    && left.optionAssets.every((asset, index) => JSON.stringify(canonical(asset)) === JSON.stringify(canonical(right.optionAssets[index])));
}

/**
 * Evaluate V-17: spec structure, spec/stem agreement, spec/key agreement,
 * rendered markup equals the supplied assets, and the answer is not encoded in
 * the image (changing `answer` must not change it).
 *
 * @param {object} input
 * @param {object} input.visualSpec
 * @param {string} input.test
 * @param {object} input.key a validated key
 * @param {{stemAsset?: object, optionAssets?: (object | null)[]}} input.assets supplied assets
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function visualSpecGate({ visualSpec, test, key, assets }) {
  const validation = validateVisualSpec(visualSpec);
  if (!validation.ok) return validation;
  const tops = topKeys(test, key);
  if (tops.length !== 1 || tops[0] !== visualSpec.answer) return { ok: false, reason: 'answer_not_keyed' };
  if (assets?.stemAsset === undefined || !Array.isArray(assets?.optionAssets)) {
    return { ok: false, reason: 'rendered_assets_missing' };
  }
  const rendered = renderVisualSpec(visualSpec);
  if (!sameAssets(rendered, assets)) return { ok: false, reason: 'assets_do_not_match_spec' };
  const changedAnswer = visualSpec.answer === 'A' ? 'B' : 'A';
  const changed = renderVisualSpec({ ...visualSpec, answer: changedAnswer });
  if (!sameAssets(rendered, changed)) return { ok: false, reason: 'answer_leaked_into_render' };
  return { ok: true };
}
