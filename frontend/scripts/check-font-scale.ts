/**
 * Regression check for the Ukuran teks setting: unknown or missing stored values fall back to the default, a
 * blocked storage does not throw, and the three steps are exactly the documented set. `node --experimental-strip-types
 * scripts/check-font-scale.ts`.
 */
import { DEFAULT_FONT_SCALE, FONT_SCALES, readFontScale } from '../src/state/fontScale.ts'

const check = (cond: unknown, message: string): asserts cond => {
  if (!cond) throw new Error(`font scale check failed: ${message}`)
}

// A tiny localStorage stand-in: the module reads it at call time, so the value can be swapped per case.
const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
})

check(DEFAULT_FONT_SCALE === 'normal', 'the documented default is the normal size')
check(store.get('tryoutsim-font-scale') === undefined, 'nothing is written before a choice')

check(readFontScale() === 'normal', 'a missing preference reads as the default')
store.set('tryoutsim-font-scale', 'sangat-besar')
check(readFontScale() === 'sangat-besar', 'a known preference is read back')
store.set('tryoutsim-font-scale', 'gigantic')
check(readFontScale() === 'normal', 'an unknown preference falls back to the default, never a crash')

// Storage blocked (private mode): still the default, not a throw.
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: () => {
      throw new Error('SecurityError')
    },
    setItem: () => {
      throw new Error('SecurityError')
    },
  },
})
check(readFontScale() === 'normal', 'blocked storage reads as the default')

check(FONT_SCALES.length === 3, 'three documented steps')
