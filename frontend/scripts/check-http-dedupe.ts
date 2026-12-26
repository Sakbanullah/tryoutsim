/**
 * `npm run fixtures` — GETs in flight are shared; writes are not (`src/data/httpClient.ts`).
 *
 * Stubs `fetch` because the assertion is about how many requests leave the client, not about the backend.
 */

import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.endsWith('/data/httpClient.ts')) return result
    return { ...result, source: String(result.source).replaceAll('import.meta.env.DEV', 'false') }
  },
})

const check = (cond: unknown, message: string): asserts cond => {
  if (!cond) throw new Error(`http dedupe check failed: ${message}`)
}

const calls: string[] = []
/** Resolve on demand so both callers are provably in flight at once. */
let open: Array<() => void> = []

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push(`${init?.method ?? 'GET'} ${String(input)}`)
  const gate = Promise.withResolvers<void>()
  open.push(gate.resolve)
  await gate.promise
  const body = { data: { ok: true, authenticated: true } }
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

// Dynamic on purpose: `registerHooks` must be installed before this module loads (test-only module boundary).
const { httpClient } = await import('../src/data/httpClient.ts')

open = []
const twoReads = Promise.all([httpClient.bootstrap(), httpClient.bootstrap()])
check(calls.length === 1, `two parallel GETs share one request, saw ${calls.length}`)
open.splice(0).forEach((release) => release())
const [a, b] = await twoReads
check(a.ok && b.ok, 'both callers get the shared result')

// No memory cache yet: a later GET is a new request.
open = []
const later = httpClient.bootstrap()
open.splice(0).forEach((release) => release())
await later
check(calls.length === 2, `a later GET is not served from a cache, saw ${calls.length}`)

// Writes are never deduplicated: two identical intents are two requests.
open = []
const twoWrites = Promise.all([httpClient.loginOwner('x'), httpClient.loginOwner('x')])
check(calls.filter((c) => c.startsWith('POST')).length === 2, 'two parallel writes both leave the client')
open.splice(0).forEach((release) => release())
await twoWrites

console.log('ok · parallel GETs share one request')
console.log('ok · a later GET is not cached (dedupe only)')
console.log('ok · writes are never deduplicated')
