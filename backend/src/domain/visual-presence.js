/**
 * V-16 visual-presence gate (QUESTION_SVG_ASSET_SPECIFICATION §3 rule 1):
 * a question that needs an illustration must carry one. Text that refers to an
 * image, or a placeholder, without an asset is refused; it is never replaced by
 * a description or by an auto-generated image.
 *
 * D-2 is preserved: a self-contained symbol sequence (○ ● ▲ ■) is text and
 * passes without an asset as long as it does not point at a missing image.
 */

const VISUAL_REFERENCE_PATTERNS = Object.freeze([
  /\bgambar\b/i,
  /\bilustrasi\b/i,
  /\bdiagram\b/i,
  /\bgrafik\b/i,
  /\bpola\s+gambar\b/i,
  /\bjaring-jaring\b/i,
  /\[(?:gambar|ilustrasi|diagram|image)[^\]]*\]/i,
]);

/**
 * Whether the stem points at an image that should exist.
 * @param {unknown} stem
 * @returns {boolean}
 */
export function mentionsVisual(stem) {
  return typeof stem === 'string' && VISUAL_REFERENCE_PATTERNS.some((pattern) => pattern.test(stem));
}

/**
 * Whether any stem or option asset is present.
 * @param {{stemAsset?: unknown, optionAssets?: unknown[]}} input
 * @returns {boolean}
 */
export function hasVisualAsset({ stemAsset, optionAssets }) {
  if (stemAsset !== undefined && stemAsset !== null) return true;
  return Array.isArray(optionAssets) && optionAssets.some((asset) => asset !== undefined && asset !== null);
}

/**
 * Evaluate V-16.
 * @param {{stem: unknown, needsVisual?: unknown, stemAsset?: unknown, optionAssets?: unknown[]}} input
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function visualPresenceCheck({ stem, needsVisual, stemAsset, optionAssets }) {
  const declared = needsVisual === true;
  const referenced = mentionsVisual(stem);
  if (!declared && !referenced) return { ok: true };
  if (hasVisualAsset({ stemAsset, optionAssets })) return { ok: true };
  return {
    ok: false,
    reason: declared ? 'needs_visual_without_asset' : 'stem_references_missing_asset',
  };
}
