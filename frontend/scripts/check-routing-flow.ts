/**
 * Runnable check for the global AI model data flow (AI_PROVIDER_ARCHITECTURE §4; product decision: one global model).
 * `node --experimental-strip-types scripts/check-routing-flow.ts`.
 *
 * What it proves:
 *   1. the client and the mock speak one shape: a global `default` and nothing per task;
 *   2. a model chosen on a provider is saved through the same two routes the UI calls, and is read back by the
 *      global resolver (`GET /ai-routing` → `{ default }`), so UI, persistence and resolution use one record;
 *   3. the backend's route refuses an unknown provider id with the field path the client expects;
 *   4. each failure the backend can answer for the routing has its own client message — a missing model, a missing
 *      provider, an untested pair and a transport failure never collapse into one sentence;
 *   5. a 5xx the backend answers itself is an `unavailable` outcome, never a `NETWORK` failure.
 */
import { registerHooks, createRequire } from 'node:module'

// Node runs TypeScript but not Vite: resolve `./x` to `./x.ts` or `./x/index.ts`, give `react` a URL (the check imports
// the pure `actionMessage`, and the import chain reaches React), and replace `import.meta.env` the way Vite does.
const require = createRequire(import.meta.url)
const toUrl = (path: string) => `file:///${path.split(String.fromCharCode(92)).join('/')}`
const REACT = toUrl(require.resolve('react'))

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.')) {
      if (/\.[cm]?[jt]sx?$/.test(specifier)) return nextResolve(specifier, context)
      try {
        return nextResolve(`${specifier}.ts`, context)
      } catch {
        return nextResolve(`${specifier}/index.ts`, context)
      }
    }
    if (specifier === 'react') return { url: REACT, shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.endsWith('/mock/mockClient.ts') && !url.endsWith('/data/httpClient.ts') && !url.endsWith('/data/index.ts')) {
      return result
    }
    const source = String(result.source)
      .replace('import.meta.env.DEV', 'false')
      .replace('import.meta.env.VITE_API_MODE', "'http'")
    return { ...result, source }
  },
})

const { mockClient } = await import('../src/mock/mockClient.ts')
const { __httpMapping } = await import('../src/data/httpClient.ts')
const { toOutcome } = await import('../src/data/errors.ts')
const { actionMessage } = await import('../src/features/shared/useAction.ts')

const check = (cond: unknown, message: string): asserts cond => {
  if (!cond) throw new Error(`routing flow check failed: ${message}`)
}

// 1. One shape on both sides.
const loaded = await mockClient.routing()
check(loaded.ok, 'routing loads')
if (!loaded.ok) throw new Error('unreachable')
check(Object.keys(loaded.data).join() === 'default', 'the routing record is the global default alone')

// 2. The UI's save path (provider default, then global default) is read back by the resolver.
const provider = loaded.data.default.providerId
check(provider !== null, 'the mock starts with a provider')
const savedProvider = await mockClient.updateProvider(provider!, { defaultModel: 'vendor/model-42' })
check(savedProvider.ok, 'the provider default is saved')
const savedRouting = await mockClient.saveRouting({ default: { providerId: provider, modelId: 'vendor/model-42' } })
check(savedRouting.ok, 'the global default is saved')
const reread = await mockClient.routing()
check(reread.ok && reread.data.default.modelId === 'vendor/model-42', 'the resolver reads the model the UI saved')

// 3. Unknown provider: the route's field path, mapped to a validation outcome.
const refused = await mockClient.saveRouting({ default: { providerId: 'prov-missing', modelId: 'm' } })
check(!refused.ok && refused.failure.status === 400, 'an unknown provider is a 400')
if (!refused.ok && refused.failure.status === 400) {
  check(refused.failure.fields[0]?.path === 'default.providerId', 'the field is default.providerId')
  check(toOutcome(refused.failure).kind === 'validation', 'it maps to a validation outcome')
}

// 4. Distinct sentences for distinct causes.
const say = (reason: string) => actionMessage(toOutcome({ status: 409, code: 'CONFLICT', reason }))
const sentences = ['global_model_unset', 'provider_missing', 'model_missing', 'provider_untested'].map(say)
check(sentences.every((s) => s !== null), 'every routing conflict has a sentence')
check(new Set(sentences).size === 4, 'the four causes never collapse into one sentence')
check(!/tugas ini/i.test(sentences.join(' ')), 'no sentence names a per-task model')
const transport = actionMessage(toOutcome({ status: 0, code: 'NETWORK', message: 'fetch failed' }))
check(transport !== null && !sentences.includes(transport), 'a transport failure is its own sentence')

// 5. A backend 5xx is not a transport failure.
const serverError = __httpMapping.toFailure(500, {
  error: { code: 'INTERNAL', message: 'Unexpected error.', details: { reason: 'the resolver could not read the routing' } },
}, null)
check(serverError.status === 500, 'a 5xx keeps its status')
const serverOutcome = toOutcome(serverError)
check(serverOutcome.kind === 'unavailable', `a 5xx maps to unavailable, got ${serverOutcome.kind}`)
check(serverOutcome.kind === 'unavailable' && /resolver could not read/.test(serverOutcome.reason ?? ''), 'the backend reason is kept')
const notFound = __httpMapping.toFailure(404, { error: { code: 'NOT_FOUND', message: 'x', details: {} } }, null)
check(toOutcome(notFound).kind === 'notFound', 'a 404 stays notFound')

console.log('ok · routing is one global default on both sides')
console.log('ok · the UI save path is read back by the resolver')
console.log('ok · an unknown provider is a 400 on default.providerId')
console.log('ok · unset / missing provider / missing model / untested each say their own thing')
console.log('ok · a backend 5xx is unavailable, not NETWORK')
