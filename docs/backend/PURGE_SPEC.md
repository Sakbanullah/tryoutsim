# Purge Specification (fresh start)

Canonical rules for `GET /purge/preview` and `POST /purge` — the destructive "fresh start" that empties
operational data. Code: `backend/src/repositories/purge.js`, `backend/src/routes/purge.js`,
`backend/scripts/fresh-start.js`. Routes are **owner-only** (the admin default of
[AUTHENTICATION](./AUTHENTICATION.md)) and are mounted only when `main.js` passes `purge: true`.

## 1. Scope

Two groups, and the line between them is fixed:

| Removed | Kept |
|---|---|
| Generation jobs and their batches; sessions with answers, snapshots and results; participants no session points at; questions with versions, validation records and reviews; custom packages with their versions | Exam configs with thresholds and approvals; providers and AI routing; competencies; materials; the four built-in packages |

Scope is explicit: `all` (the fresh start), `package` / `question` / `job` with `targetIds`. A purge never
widens a scope on its own; a scoped request that names no existing row is refused (`404`).

## 2. Preview

`GET /purge/preview` runs each phase's `count` and returns
`{ categories: [{ key, label, count }], total }`. Read-only: no trigger is suspended and nothing is deleted.

## 3. Purge

`POST /purge` runs every phase in dependency order inside **one transaction** — either every phase commits or
none does. Each phase reports what it removed so a failure names the phase.

### 3.1 Phases

| Order | Key | Removes |
|---|---|---|
| 1 | `generation_jobs` | Jobs and their batches |
| 2 | `sessions` | Sessions with answers, snapshot and result |
| 3 | `participants` | Participant rows no session points at (scope `all`) |
| 4 | `questions` | Questions, versions, validation records, reviews |
| 5 | `packages` | Custom packages and versions |

Scoped requests run the phases their scope needs: `package` → `sessions`, `packages`; `question` →
`sessions`, `questions`; `job` → `generation_jobs`.

Sessions are removed through `tryoutsim.delete_session` (the app role holds no `DELETE` on the session
family). Question history is deleted by direct `DELETE` after its append-only guards are suspended (§3.2),
inside the same transaction. No new SQL privilege is granted by a purge.

### 3.2 Append-only guards

Five triggers are `ENABLE ALWAYS`. The purge suspends exactly these — named in code, never discovered —
from the first destructive phase on, inside the transaction:

`question_version_append_only` · `validation_record_append_only` · `question_review_append_only` ·
`question_report_guard` · `package_version_append_only`

The original enable state is read from `pg_trigger` before suspension and restored before `COMMIT`
(`A` → `ALWAYS`, `R` → `REPLICA`, `O` → `ORIGIN`), then read back to prove the restore. A trigger that
is missing, or that does not return to its saved state, rolls the whole transaction back. Suspension
happens only when the request carries `allowTriggerBypass: true`; a request refused by validation never
reaches it.

The alternative — `session_replication_role = replica` — is superuser-only, which is why the app
connection uses per-trigger suspension instead.

## 4. Concurrency

A phase and the runner serialise on the job row lock. `PURGE_SPEC §4.3` covers the one window the lock
cannot: a job the runner holds in this process but has not yet written. `liveJobProbe` exposes that set, and a
job-scope purge refuses with `409 CONFLICT` (`reason: 'generation_running'`) while any job is running.

## 5. Refusals

| Situation | Answer |
|---|---|
| Missing or wrong `confirm` | `400 VALIDATION_FAILED` — the body must carry the phrase `HAPUS SEMUA DATA OPERASIONAL` |
| `targetIds` names no existing row | `404 NOT_FOUND` |
| Package scope names a built-in package | `409 CONFLICT` (`reason: 'builtin_package'`) |
| Job scope while a generation job runs | `409 CONFLICT` (`reason: 'generation_running'`) |

The confirmation phrase is a guard against a stray POST, not a secret: a caller that can reach an owner
session can read it here.

## 6. CLI

`backend/scripts/fresh-start.js` performs the same operation for the **local development database only**
(`127.0.0.1:5432/tryoutsim`, superuser, one transaction). It prints the plan unless `--apply` is passed,
and refuses any other target.
