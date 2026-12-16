/**
 * Regression check for the tryout-only scope (AUD-96): package management, including the delete
 * dialog and its deletion-impact read, is not present in the learner package picker.
 * `node --experimental-strip-types scripts/check-dialog-read.ts`.
 */
import { readFileSync } from 'node:fs'

const check = (cond: unknown, message: string): asserts cond => {
  if (!cond) throw new Error(`dialog read check failed: ${message}`)
}

const source = readFileSync(new URL('../src/features/tryout/TryoutList.tsx', import.meta.url), 'utf8')

check(!source.includes('readSessions'), 'the learner picker does not read sessions for a delete dialog')
check(!source.includes('Jumlah sesi tidak dapat dibaca'), 'the deletion-impact notice is not in the learner picker')
check(!source.includes('retirePackage'), 'the learner picker does not retire packages')
check(!source.includes('bulkDeletePackages'), 'the learner picker has no bulk delete action')
