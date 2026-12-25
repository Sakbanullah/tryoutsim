/**
 * Runnable check for the mock's route behaviour: `npm run fixtures` (runs after check-fixtures.ts).
 *
 * The app imports modules without extensions (vite resolves them); Node's type stripping does not, and
 * it has no `import.meta.env`. One loader hook fixes both for this run only. Additive: nothing in
 * src/mock changes to satisfy the script.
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
    if (!url.endsWith('/mock/mockClient.ts')) return result
    const source = String(result.source).replace('import.meta.env.DEV', 'false')
    return { ...result, source }
  },
})

const { mockClient, __mockState, approvalHistory } = await import('../src/mock/mockClient.ts')

const check = (cond: unknown, message: string): asserts cond => {
  if (!cond) throw new Error(`mock route check failed: ${message}`)
}
const reasonOf = (r: Awaited<ReturnType<typeof mockClient.bulkArchive>>, reason: string) =>
  check(!r.ok && r.failure.code === 'CONFLICT' && r.failure.reason === reason, `expected 409 ${reason}`)

// startSession: missing package, unavailable package, startable package.
check(!(await mockClient.startSession({ packageId: 'nope', mode: 'tryout' })).ok, 'unknown package is 404')
reasonOf(await mockClient.startSession({ packageId: 'pkg-tryout-twk', mode: 'tryout' }), 'no_eligible_stock')
const started = await mockClient.startSession({ packageId: 'pkg-drill-numerik', mode: 'latihan' })
check(started.ok, 'drill package starts')

// Retiring leaves the list, keeps the package readable, and is refused twice.
const beforeRetire = await mockClient.sessions()
check((await mockClient.retirePackage('nope')).ok === false, 'unknown package is not retirable')
const retired = await mockClient.retirePackage('pkg-tryout-tiu')
check(retired.ok && retired.data.retiredAt !== null, 'package retired')
reasonOf(await mockClient.retirePackage('pkg-tryout-tiu'), 'illegal_transition')
check((await mockClient.package('pkg-tryout-tiu')).ok, 'a retired package stays readable')
const listedAfter = await mockClient.packages()
check(!listedAfter.ok || !listedAfter.data.some((p) => p.id === 'pkg-tryout-tiu'), 'retired package is not listed')
const afterRetire = await mockClient.sessions()
check(beforeRetire.ok && afterRetire.ok && afterRetire.data.length === beforeRetire.data.length, 'session history untouched')

// A provisional session is startable; it scores with `approval: null` (the withheld verdict) until approved.
if (started.ok) {
  const scored = await mockClient.submitSession(started.data.sessionId, { answers: [] })
  check(scored.ok, 'provisional submit scores without approval')
  const result = await mockClient.sessionResult(started.data.sessionId)
  check(result.ok && result.data.approval === null, 'verdict withheld without approval')
  __mockState.setApproval({ configId: 'skd-cpns-2026-provisional', configVersion: 1, scoringVersion: 1, regulatoryBasisHash: 'x', approvedByUserAt: '', approvedBy: '', acknowledgedWarnings: [] })
  const verdict = await mockClient.sessionResult(started.data.sessionId)
  check(verdict.ok && verdict.data.approval !== null, 'a matching approval is carried into the result')
  __mockState.setApproval(null)
}

// Pause (E16): the clock stops, a second pause is harmless, and a closed session refuses it.
const toPause = await mockClient.startSession({ packageId: 'pkg-drill-numerik', mode: 'latihan' })
check(toPause.ok, 'a session starts to test pause')
if (toPause.ok) {
  const pauseId = toPause.data.sessionId
  const first = await mockClient.pauseSession(pauseId)
  check(first.ok && first.data.runningSince === null, 'pause stops the clock')
  const stored = await mockClient.session(pauseId)
  check(stored.ok && stored.data.runningSince === null, 'the stored session is paused')
  const second = await mockClient.pauseSession(pauseId)
  check(second.ok, 'a second pause is accepted')
  check(second.ok && first.ok && second.data.activeMs === first.data.activeMs, 'pausing twice adds no active time')
  check(!(await mockClient.pauseSession('missing-session')).ok, 'an unknown session is not pausable')
  check((await mockClient.submitSession(pauseId, { answers: [] })).ok, 'the paused session still submits')
  const closed = await mockClient.pauseSession(pauseId)
  reasonOf(closed, 'already_submitted')
}

// bulkArchive: one bad id leaves every question untouched.
const all = await mockClient.questions({})
check(all.ok, 'questions list')
const firstActive = all.data.find((q) => q.lifecycle === 'active')!
reasonOf(await mockClient.bulkArchive([firstActive.id, 'missing-id']), 'illegal_transition')
const after = await mockClient.question(firstActive.id)
check(after.ok && after.data.lifecycle === 'active', 'nothing archived on failure')

// A critical report quarantines (AUD-95: there is no sampling route any more).
check((await mockClient.reportQuestion(firstActive.id, { severity: 'critical', category: 'x', note: 'uji' })).ok, 'report accepted')
const quarantined = await mockClient.question(firstActive.id)
check(quarantined.ok && quarantined.data.lifecycle === 'quarantined', 'critical report quarantines')

// A generation job stores normal `active` questions and reports the four counts (AUD-95).
const queued = await mockClient.createGenerationJob({ competencyIds: ['TWK.1'], count: 2, difficulty: 'medium' })
check(queued.ok, 'generation job accepted')
if (queued.ok) {
  let job = await mockClient.generationJob(queued.data.jobId)
  for (let i = 0; i < 6 && job.ok && job.data.status !== 'done'; i += 1) job = await mockClient.generationJob(queued.data.jobId)
  check(job.ok && job.data.status === 'done', 'job reaches done')
  if (job.ok) {
    check(job.data.questions.length === 2 && job.data.produced === 2, 'two stored questions')
    check(job.data.questions.every((q) => q.lifecycle === 'active'), 'stored questions are active, never drafts')
    check(job.data.failed === 0 && job.data.rejected === 1 && job.data.unparsed === 0, 'the report counts rejected separately')
  }
}

// Bulk delete (PURGE_SPEC §6): all-or-nothing validation, built-ins refused, counts reported.
const beforeDelete = await mockClient.questions({})
check(beforeDelete.ok, 'questions list before bulk delete')
const doomed = beforeDelete.ok ? beforeDelete.data.slice(0, 2).map((q) => q.id) : []
const refusedDelete = await mockClient.bulkDeleteQuestions(['does-not-exist', ...doomed])
check(!refusedDelete.ok && refusedDelete.failure.code === 'NOT_FOUND', 'one unknown id refuses the whole bulk delete')
const stillThere = await mockClient.questions({})
check(stillThere.ok && stillThere.data.length === (beforeDelete.ok ? beforeDelete.data.length : -1), 'a refused bulk delete removes nothing')
const deletedQuestions = await mockClient.bulkDeleteQuestions(doomed)
check(deletedQuestions.ok && deletedQuestions.data.deletedCount === doomed.length, 'bulk delete removes the selected questions')
const afterDelete = await mockClient.questions({})
check(afterDelete.ok && !afterDelete.data.some((q) => doomed.includes(q.id)), 'deleted questions leave the list')

const builtinRefused = await mockClient.bulkDeletePackages(['pkg-tryout-twk'])
check(!builtinRefused.ok && builtinRefused.failure.code === 'CONFLICT', 'a built-in package cannot be bulk-deleted')
const customPackage = await mockClient.packages('tryout')
const doomedPackage = customPackage.ok ? customPackage.data.find((p) => p.source !== 'builtin') : undefined
if (doomedPackage) {
  const deletedPackage = await mockClient.bulkDeletePackages([doomedPackage.id])
  check(deletedPackage.ok && deletedPackage.data.deletedCount === 1, 'a custom package is bulk-deleted')
  const afterPackages = await mockClient.packages('tryout')
  check(afterPackages.ok && !afterPackages.data.some((p) => p.id === doomedPackage.id), 'the deleted package leaves the list')
} else {
  check(customPackage.ok && customPackage.data.every((p) => p.source === 'builtin'), 'fixture has no custom tryout package')
}

const sessionsBefore = await mockClient.sessions()
const sessionIds = sessionsBefore.ok ? sessionsBefore.data.slice(0, 2).map((s) => s.id) : []
if (sessionIds.length > 0) {
  const deletedSessions = await mockClient.bulkDeleteSessions([...sessionIds, 'missing-session'])
  check(
    deletedSessions.ok && deletedSessions.data.deletedCount === sessionIds.length && deletedSessions.data.outcomes.length === sessionIds.length + 1,
    'bulk session delete reports each id, unknown ones included',
  )
  const sessionsAfter = await mockClient.sessions()
  check(sessionsAfter.ok && !sessionsAfter.data.some((s) => sessionIds.includes(s.id)), 'deleted sessions leave the list')
}

// Providers: empty key rejected; the only provider cannot be deleted.
const badKey = await mockClient.createProvider({ preset: 'custom', name: 'x', baseUrl: 'http://x', key: ' ', timeoutMs: 1, retries: 0 })
check(!badKey.ok && badKey.failure.code === 'VALIDATION_FAILED', 'empty key rejected')
reasonOf(await mockClient.deleteProvider('local-mock'), 'last_provider')
// An endpoint edit is stored on the provider row, and a test still names only the provider.
const edited = await mockClient.updateProvider('local-mock', { baseUrl: 'http://127.0.0.1:11434/v1', timeoutMs: 15000, retries: 1 })
check(edited.ok && edited.data.timeoutMs === 15000 && edited.data.retries === 1, 'provider config edited in place')
check((await mockClient.testProvider('local-mock')).ok, 'a saved provider is testable with no extra input')

// Trends below three points are insufficient_data.
const trend = await mockClient.trends('TKP.PELAYANAN_PUBLIK')
check(trend.ok && trend.data.state === 'insufficient_data', 'fewer than 3 points is insufficient_data')
// The seed history is mock data standing in for a real history, so it is deletable like any other row.
check((await mockClient.deleteSession('ses-demo-01')).ok === true, 'a seed history row is deletable')
check((await mockClient.deleteSession('ses-demo-01')).ok === false, 'the same row cannot be deleted twice')

// Exam configs: the server's acknowledgement list, create validation, and the deletion gate.
const PROVISIONAL = 'skd-cpns-2026-provisional'
const ACK_IDS = ['UNV-03', 'UNV-04', 'UNV-05', 'UNV-09', 'UNV-10']
const provisionalDetail = await mockClient.examConfig(PROVISIONAL)
check(provisionalDetail.ok, 'provisional config detail')
if (provisionalDetail.ok) {
  check(
    provisionalDetail.data.acknowledgements?.map((a) => a.id).join(',') === ACK_IDS.join(',')
      && provisionalDetail.data.acknowledgements.every((a) => a.text.length > 0),
    'a provisional config carries the five acknowledgements with their texts',
  )
}
const nonProvisional = await mockClient.examConfig('skd-cpns-2024')
check(nonProvisional.ok && nonProvisional.data.acknowledgements?.length === 0, 'a non-provisional config carries none')
check(!(await mockClient.examConfig('skd-sekolah-kedinasan-2026')).ok, 'a Kedinasan row is never addressable')

const draft = {
  id: 'skd-cpns-2026-test',
  examYear: 2026,
  state: 'provisional' as const,
  durationMinutes: null,
  counts: { twk: 30, tiu: 35, tkp: 45 },
  weights: { twk: 5, tiu: 5, tkpMin: 1, tkpMax: 5 },
  maxScore: 550,
  scoringVersion: 1,
  thresholds: { mode: 'none' as const },
  basisRefs: [],
  notice: 'Catatan uji.',
  acknowledgedWarnings: [...ACK_IDS],
}
const badField = (r: Awaited<ReturnType<typeof mockClient.createExamConfig>>) => {
  check(!r.ok && r.failure.status === 400, 'create is a 400')
  return r.failure.fields?.map((f) => f.path) ?? []
}
check(badField(await mockClient.createExamConfig({ ...draft, itemCount: 110 } as never)).includes('itemCount'), 'an unknown field is refused')
check(badField(await mockClient.createExamConfig({ ...draft, acknowledgedWarnings: ACK_IDS.slice(1) })).includes('acknowledgedWarnings'), 'a missing acknowledgement is refused')
const created = await mockClient.createExamConfig(draft)
check(created.ok && created.data.id === draft.id && created.data.acknowledgements?.length === 5, 'the documented body is accepted')
check(badField(await mockClient.createExamConfig(draft)).includes('id'), 'a duplicate id is refused')

// Deletion: the block reasons mirror the backend's, the clean config goes 204 → 404.
// An approval once recorded for the provisional config stands in as its history row (the check above cleared it).
approvalHistory.set(PROVISIONAL, { configId: PROVISIONAL, configVersion: 1, scoringVersion: 1, regulatoryBasisHash: 'x', approvedByUserAt: '', approvedBy: '', acknowledgedWarnings: [] })
const blocked = await mockClient.configDeletionImpact(PROVISIONAL)
check(blocked.ok && !blocked.data.deletable, 'the provisional config is not deletable while a session uses it')
if (blocked.ok) {
  const reasons = blocked.data.blockers.map((b) => b.reason)
  check(reasons.includes('in_use_by_session'), 'session use is a blocker')
check(reasons.includes('has_approval_history'), 'approval history is a blocker')
check(blocked.data.impact.basisRefsRemoved === 2, 'the impact counts the basis refs')
}
const pinned = await mockClient.configDeletionImpact('skd-cpns-2024')
check(pinned.ok && pinned.data.blockers.some((b) => b.reason === 'has_package_pins'), 'package pins are a blocker')
check(!(await mockClient.configDeletionImpact('nope')).ok, 'an unknown config has no impact')
reasonOf(await mockClient.deleteExamConfig(PROVISIONAL), 'in_use_by_session')
check(!(await mockClient.deleteExamConfig('nope')).ok, 'an unknown config is not deletable')

const draftImpact = await mockClient.configDeletionImpact(draft.id)
check(draftImpact.ok && draftImpact.data.deletable && draftImpact.data.blockers.length === 0, 'a clean config is deletable')
check((await mockClient.deleteExamConfig(draft.id)).ok, 'a clean config deletes (204)')
check(!(await mockClient.deleteExamConfig(draft.id)).ok, 'a deleted config is 404 next time')
check(!(await mockClient.examConfig(draft.id)).ok, 'a deleted config leaves the detail route')

console.log('ok · mock route checks passed')
