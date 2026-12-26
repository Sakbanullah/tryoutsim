/**
 * The per-tab GET memo behind `httpClient` (AUD-10 follow-up): a TTL entry per path, a cap, and a generation token so
 * a background refresh that started before a write can never put pre-write data back.
 *
 * This module owns no network and no React state; `httpClient` decides when to read, revalidate, and clear.
 */

export type MemoOptions = {
  /** Lifetime per path; the client gives slow reads a longer life. */
  ttlMs?: (path: string) => number
  /** Hard cap on entries; the oldest write is dropped first. */
  max?: number
  now?: () => number
}

type Entry = { data: unknown; storedAt: number }

export function createMemo({ ttlMs = () => 15_000, max = 64, now = Date.now }: MemoOptions = {}) {
  const entries = new Map<string, Entry>()
  let generation = 0

  /** Drop the oldest write once the cap is exceeded. */
  function trim() {
    while (entries.size > max) {
      let oldestKey = ''
      let oldestAt = Infinity
      for (const [key, entry] of entries) {
        if (entry.storedAt < oldestAt) {
          oldestAt = entry.storedAt
          oldestKey = key
        }
      }
      entries.delete(oldestKey)
    }
  }

  return {
    read(path: string): { data: unknown; fresh: boolean } | undefined {
      const hit = entries.get(path)
      if (hit === undefined) return undefined
      return { data: hit.data, fresh: now() - hit.storedAt < ttlMs(path) }
    },

    /** Store a response only if no `clear()` happened since the load started. */
    write(path: string, data: unknown, token: number): void {
      if (token !== generation) return
      entries.set(path, { data, storedAt: now() })
      trim()
    },

    /** The token to capture before a load; an entry written after `clear()` with an older token is discarded. */
    token(): number {
      return generation
    },

    /** Forget every entry; a later write from an older load is ignored. */
    clear(): void {
      entries.clear()
      generation += 1
    },

    size(): number {
      return entries.size
    },
  }
}
