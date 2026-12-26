/**
 * `npm run fixtures` — the GET memo (`src/data/memo.ts`) and its wiring in `httpClient`.
 *
 * Pure assertions use a fake clock; the integration half stubs `fetch` and counts requests.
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
  if (!cond) throw new Error(`http memo check failed: ${message}`)
}

const { createMemo } = await import('../src/data/memo.ts')

// ── pure memo ────────────────────────────────────────────────────────────────────────────────────────────
let clock = 0
const memo = createMemo({ ttlMs: (path) => (path === '/slow' ? 60_000 : 15_000), now: () => clock })

check(memo.read('/a') === undefined, 'a missing path is a miss')
const token = memo.token()
memo.write('/a', { n: 1 }, token)
check(memo.read('/a')?.fresh === true, 'a just-written entry is fresh')
clock = 15_000
check(memo.read('/a')?.fresh === false, 'an entry expires at its TTL')
memo.write('/slow', { n: 2 }, memo.token())
check(memo.read('/slow')?.fresh === true, 'the long-lived path keeps its own TTL')

// A write from a load that started before clear() is discarded.
const late = memo.token()
memo.clear()
memo.write('/late', { n: 3 }, late)
check(memo.read('/late') === undefined, 'a stale background refresh cannot repopulate after clear')

// The cap drops the oldest entry.
const capped = createMemo({ max: 2, now: () => clock })
const t1 = capped.token()
capped.write('/1', 1, t1)
clock += 1
capped.write('/2', 2, t1)
clock += 1
capped.write('/3', 3, t1)
check(capped.size() === 2, `the cap holds, saw ${capped.size()}`)
check(capped.read('/1') === undefined, 'the oldest entry was dropped')

// ── httpClient wiring ────────────────────────────────────────────────────────────────────────────────────
const calls: string[] = []
let loginFails = false

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = init?.method ?? 'GET'
  calls.push(`${method} ${String(input)}`)
  if (method === 'POST') {
    const status = loginFails ? 500 : 200
    const body = loginFails
      ? { error: { code: 'INTERNAL', message: 'boom', details: null, requestId: 'r' } }
      : { data: { authenticated: true } }
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }
  return new Response(JSON.stringify({ data: { snapshot: calls.length } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}) as typeof fetch

// Dynamic on purpose: `registerHooks` must be installed before this module loads (test-only module boundary).
const { httpClient } = await import('../src/data/httpClient.ts')

const first = await httpClient.bootstrap()
check(first.ok, 'the first bootstrap succeeds')
const second = await httpClient.bootstrap()
check(second.ok, 'the cached bootstrap succeeds')
check(calls.filter((c) => c.startsWith('GET')).length === 1, `the second read is cached, saw ${calls.length} calls`)

// A successful write invalidates.
await httpClient.loginOwner('x')
await httpClient.bootstrap()
check(calls.filter((c) => c.startsWith('GET')).length === 2, 'a successful write clears the cache')

// A refused write leaves the cache intact.
loginFails = true
await httpClient.loginOwner('x')
await httpClient.bootstrap()
check(calls.filter((c) => c.startsWith('GET')).length === 2, 'a refused write does not clear the cache')

console.log('ok · a memo entry is fresh until its own TTL, and a stale refresh cannot repopulate after clear')
console.log('ok · the memo cap drops the oldest entry')
console.log('ok · a second GET is served from memory without a request')
console.log('ok · a successful write clears the cache; a refused write does not')
