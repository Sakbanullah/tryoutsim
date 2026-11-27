import { useCallback, useEffect, useState } from 'react'

/**
 * Reading text size, opt-in and persisted. The `data-text-scale` attribute on <html> selects one of the
 * prose text-scale sizes in tokens.css (`prose`, `prose-lg`, `prose-xl`); only elements that mark
 * themselves as reading text use those utilities, so icons, navigation and controls never scale.
 */

export const FONT_SCALES = ['normal', 'besar', 'sangat-besar'] as const
export type FontScale = (typeof FONT_SCALES)[number]

/** The documented default: the design system's base reading size. */
export const DEFAULT_FONT_SCALE: FontScale = 'normal'

const KEY = 'tryoutsim-font-scale'

/** The label shown next to each step; the exam rationale: reading a long stem at default size. */
export const FONT_SCALE_LABEL: Record<FontScale, string> = {
  normal: 'Normal',
  besar: 'Besar',
  'sangat-besar': 'Sangat besar',
}

/** Read the stored step, falling back to the default for anything missing, unknown or when storage is blocked. */
export function readFontScale(): FontScale {
  try {
    const stored = localStorage.getItem(KEY)
    return FONT_SCALES.find((s) => s === stored) ?? DEFAULT_FONT_SCALE
  } catch {
    // Storage blocked (private mode): the default still renders correctly.
    return DEFAULT_FONT_SCALE
  }
}

/** Set the attribute the text-scale sizes in tokens.css key off. */
function applyFontScale(scale: FontScale) {
  document.documentElement.dataset.textScale = scale
}

export function useFontScale() {
  const [scale, setScale] = useState<FontScale>(readFontScale)

  useEffect(() => {
    applyFontScale(scale)
    try {
      localStorage.setItem(KEY, scale)
    } catch {
      // Preference not persisted; the change still applies for this visit.
    }
  }, [scale])

  const reset = useCallback(() => setScale(DEFAULT_FONT_SCALE), [])

  return { scale, setScale, reset }
}
