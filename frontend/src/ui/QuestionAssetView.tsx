import DOMPurify from 'dompurify'
import type { LegacyQuestionAsset, SvgInlineAsset } from '../types/contracts'
import { IconTable } from './icons'

/**
 * SVG allowlist for rendered question assets (QUESTION_SVG_ASSET_SPECIFICATION §4).
 * DOMPurify is the browser boundary; the backend validator is the authority.
 */
const ALLOWED_TAGS = [
  'svg', 'g', 'defs', 'use', 'path', 'circle', 'rect', 'line', 'polyline',
  'polygon', 'ellipse', 'text', 'tspan',
]

const ALLOWED_ATTR = [
  'xmlns', 'viewBox', 'id', 'x', 'y', 'width', 'height', 'rx', 'ry',
  'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2', 'points', 'd', 'transform',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset',
  'opacity', 'clip-rule', 'font-family', 'font-size', 'text-anchor', 'dominant-baseline',
]

const FORBID_TAGS = ['script', 'foreignObject', 'image', 'a', 'style', 'animate', 'animateTransform', 'animateMotion', 'set', 'iframe', 'object', 'embed']

const FORBID_ATTR = ['style', 'class', 'href', 'xlink:href', 'onclick', 'onload', 'onerror']

/** Sanitize one SVG markup string; returns null when it is not an inline SVG root. */
export function sanitizeSvgMarkup(markup: string): string | null {
  const clean = DOMPurify.sanitize(markup, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS,
    FORBID_ATTR,
    KEEP_CONTENT: false,
    USE_PROFILES: { svg: true },
  }).trim()
  if (!clean.startsWith('<svg') || clean.includes('<script') || clean.includes('onload=')) return null
  return clean
}

/**
 * Render a question illustration without executing markup. Old file/table assets stay supported;
 * inline SVG is sanitized before injection and wrapped in an accessible, non-interactive image role.
 */
export function QuestionAssetView({ asset }: { asset: LegacyQuestionAsset | SvgInlineAsset }) {
  if (asset.kind === 'image') {
    return (
      <figure className="mt-3 overflow-hidden rounded-[14px] border border-border bg-surface-muted">
        <img src={asset.ref} alt={asset.alt} className="h-auto max-w-full" />
      </figure>
    )
  }

  if (asset.kind !== 'svg') {
    return (
      <p className="mt-3 inline-flex items-start gap-1.5 text-sm text-muted">
        <IconTable size={16} />
        {asset.alt}
      </p>
    )
  }

  const clean = sanitizeSvgMarkup(asset.markup)
  if (clean === null) {
    return (
      <p className="mt-3 rounded-[12px] border border-border bg-surface-muted p-3 text-sm text-muted">
        Ilustrasi tidak tersedia: {asset.alt}
      </p>
    )
  }

  return (
    <figure
      role="img"
      aria-label={asset.alt}
      className="mt-3 max-w-full overflow-x-auto rounded-[14px] border border-border bg-surface p-3 [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-w-full"
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  )
}
