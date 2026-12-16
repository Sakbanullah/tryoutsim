/**
 * Structural SVG allowlist validator for inline question assets (AUD-107,
 * QUESTION_SVG_ASSET_SPECIFICATION §4). Pure: no clock, no database, no DOM.
 *
 * `saxes` is used as a real XML parser. A regex-only check is explicitly forbidden by the
 * contract: comments, CDATA, processing instructions, DOCTYPE, namespaces, and malformed markup
 * must be rejected structurally before any attribute is inspected.
 */

import { SaxesParser } from 'saxes';

const MAX_MARKUP_BYTES = 16 * 1024;

const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'use', 'path', 'circle', 'rect', 'line', 'polyline',
  'polygon', 'ellipse', 'text', 'tspan',
]);

const ALLOWED_ATTRIBUTES = new Set([
  'xmlns', 'viewBox', 'id',
  'x', 'y', 'width', 'height', 'rx', 'ry',
  'cx', 'cy', 'r',
  'x1', 'y1', 'x2', 'y2',
  'points', 'd', 'transform',
  'fill', 'fill-opacity', 'fill-rule',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
  'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset',
  'opacity', 'clip-rule',
  'font-family', 'font-size', 'text-anchor', 'dominant-baseline',
]);

const FORBIDDEN_SUBSTRINGS = [
  '<!doctype', '<![cdata[', '<?', 'javascript:', 'data:', 'file:', 'blob:', 'url(',
  '<script', '<foreignobject', '<image', '<style', '<animate', '<set',
  '<iframe', '<object', '<embed', ' on', 'href=', 'xlink:href',
];

/**
 * Build the canonical asset bundle from a stem asset and option-level assets.
 * Option assets are stored in the bundle, not duplicated into the wire option text objects.
 *
 * @param {{stemAsset?: unknown, optionAssets?: unknown[], options?: unknown}} input
 * @returns {{stemAsset?: object, optionAssets?: (object|null)[]} | undefined}
 */
export function assetBundleFrom({ stemAsset, optionAssets, options }) {
  const bundle = {};
  if (stemAsset !== undefined && stemAsset !== null) bundle.stemAsset = stemAsset;
  let resolvedOptionAssets = optionAssets;
  if (resolvedOptionAssets === undefined && Array.isArray(options)) {
    resolvedOptionAssets = options.map((option) =>
      option !== null && typeof option === 'object' ? /** @type {{asset?: unknown}} */ (option).asset ?? null : null);
  }
  if (Array.isArray(resolvedOptionAssets) && resolvedOptionAssets.some((asset) => asset !== undefined && asset !== null)) {
    bundle.optionAssets = resolvedOptionAssets.map((asset) => asset ?? null);
  }
  return Object.keys(bundle).length === 0 ? undefined : bundle;
}

/**
 * Validate one inline SVG asset.
 *
 * @param {{kind?: unknown, markup?: unknown, alt?: unknown} | null | undefined} asset
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function validateSvgAsset(asset) {
  if (asset === null || asset === undefined) return { ok: false, reason: 'asset_missing' };
  if (typeof asset !== 'object') return { ok: false, reason: 'asset_not_object' };

  const { kind, markup, alt } = asset;
  if (kind !== 'svg') return { ok: false, reason: 'asset_kind' };
  if (typeof alt !== 'string' || alt.trim().length === 0) return { ok: false, reason: 'asset_alt' };
  if (typeof markup !== 'string' || markup.trim().length === 0) return { ok: false, reason: 'asset_markup' };
  if (Buffer.byteLength(markup, 'utf8') > MAX_MARKUP_BYTES) return { ok: false, reason: 'asset_too_large' };

  const lowered = markup.toLowerCase();
  if (FORBIDDEN_SUBSTRINGS.some((needle) => lowered.includes(needle))) {
    return { ok: false, reason: 'asset_forbidden_content' };
  }

  const parser = new SaxesParser({ xmlns: false });
  const stack = [];
  let rootSeen = false;
  let rootName = null;
  let problem = null;

  /** Record the first structural problem and stop the parse. */
  const fail = (reason) => {
    if (problem === null) problem = reason;
  };

  parser.on('error', (error) => fail(`xml_error:${error.message}`));
  parser.on('opentag', (tag) => {
    const name = tag.name;
    if (!ALLOWED_ELEMENTS.has(name)) return fail(`element:${name}`);
    if (stack.length === 0) {
      if (rootSeen || name !== 'svg') return fail('root_not_svg');
      rootSeen = true;
      rootName = name;
    } else if (name === 'svg') {
      return fail('nested_svg');
    }
    for (const attrName of Object.keys(tag.attributes)) {
      if (!ALLOWED_ATTRIBUTES.has(attrName)) return fail(`attribute:${attrName}`);
      if (attrName.toLowerCase().startsWith('on')) return fail(`attribute:${attrName}`);
    }
    const attrs = tag.attributes;
    if (stack.length === 0) {
      if (attrs.xmlns !== 'http://www.w3.org/2000/svg') return fail('xmlns');
      if (typeof attrs.viewBox !== 'string' || attrs.viewBox.trim().length === 0) return fail('viewBox');
    }
    if (name === 'use') {
      const href = attrs['xlink:href'] ?? attrs.href;
      if (typeof href !== 'string' || !href.startsWith('#')) return fail('use_href');
    }
    stack.push(name);
  });
  parser.on('closetag', () => {
    if (stack.length > 0) stack.pop();
  });
  parser.on('comment', () => fail('comment'));
  parser.on('cdata', () => fail('cdata'));
  parser.on('processinginstruction', () => fail('processing_instruction'));
  parser.on('doctype', () => fail('doctype'));

  try {
    parser.write(markup).close();
  } catch {
    return { ok: false, reason: problem ?? 'xml_parse' };
  }

  if (problem !== null) return { ok: false, reason: problem };
  if (!rootSeen || rootName !== 'svg' || stack.length !== 0) return { ok: false, reason: 'not_one_svg_root' };
  return { ok: true };
}

/**
 * Validate the asset object attached to a question and its options.
 *
 * @param {{stemAsset?: unknown, optionAssets?: unknown[]}} assets
 * @returns {{ok: true} | {ok: false, reason: string, path: string}}
 */
export function validateQuestionAssets({ stemAsset, optionAssets }) {
  if (stemAsset !== undefined && stemAsset !== null) {
    const stem = validateSvgAsset(stemAsset);
    if (!stem.ok) return { ok: false, reason: stem.reason, path: 'asset' };
  }
  if (optionAssets !== undefined && optionAssets !== null) {
    if (!Array.isArray(optionAssets)) return { ok: false, reason: 'option_assets_not_array', path: 'options' };
    for (const [index, asset] of optionAssets.entries()) {
      if (asset === undefined || asset === null) continue;
      const option = validateSvgAsset(asset);
      if (!option.ok) return { ok: false, reason: option.reason, path: `options[${index}].asset` };
    }
  }
  return { ok: true };
}
