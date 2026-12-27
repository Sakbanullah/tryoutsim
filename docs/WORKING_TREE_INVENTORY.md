# Working tree inventory — pending changes at hand-over

Snapshot of the uncommitted work found in the repository after the release-stabilisation pass
(`f74b42c` … `0db1065`). This is an inventory, **not** an approval: nothing listed here is active in the
shipped backend until it is reviewed and committed. Each group names what it touches and whether it
needs a decision before it is committed.

**Historical snapshot.** It records the tree as it was at hand-over. The reviewed-generation gate
([AUDIT.md](./AUDIT.md) AUD-110) superseded the "no review step" reading of Groups A and B; the canonical
contracts are the documents under `docs/product`, `docs/ai` and `docs/backend`, not this inventory.

## Committed during this pass

| Commit | Change |
|---|---|
| `9744337` | `fix(exam)` — a config is deletable when its removal leaves the resolver's pick unchanged |
| `2b80cdf` | `fix(scripts)` — fixture cleanup verifies its own transaction; an empty plan takes no lock |
| `33d9a4d` | `fix(progres)` — the history dialog no longer requests `/sessions//deletion-impact`; tab icon added |
| `0db1065` | `fix(scripts)` — the rebuilt config is removed when a fixture would outrank it |
| (this pass) | `feat(packages)` — a full simulation fills TWK/TIU/TKP from the config counts and refuses a short bank; `scripts/seed-skd-bank.js` + `scripts/data/skd-*.mjs` (110 authored practice questions) |
| (this pass) | `fix(scripts)` — a retired package reusing a built-in id is a fixture |

## Group A — Question lifecycle without review (backend + docs)

**What:** the draft/review accepted workflow is removed: `question-lifecycle.js` (−49 lines), the accept
route, `question-bank.js` draft helpers, `POST /questions` stores a passing question `active` and
eligible (AUD-95), `validation_record` written on every write path (`repositories/question-validation.js`,
new). Docs: `QUESTION_SPECIFICATION` (§3, §5 rewritten), `VALIDATION`, `API_SPECIFICATION` §7.1/§7.1a.
**State:** code imports cleanly and the suite passes with it; it is the shape the committed seed script
relies on.
**Disposition supported by:** Product Owner 2026-11-14 (no review step; recorded in AUDIT and the specs).

## Group B — AI generation stores active questions (backend + docs)

**What:** `generation-job.js` (+97), `domain/generation.js`, `routes/index.js` (inserts through
`validateAndRecord`), generation counters (`produced/rejected`), `GENERATION_JOBS`, `QUESTION_GENERATION`.
**State:** compiles; AI path not exercised end-to-end (no provider configured).

## Group C — Fresh start and bulk delete (purge) — **live**

**What:** `repositories/purge.js` (new), `routes/purge.js` (new), `routes/packages.js`
(`POST /packages/bulk-delete`), `config.js` (`DATABASE_URL_SERVE`), `main.js`, `scripts/fresh-start.js`,
tests `purge-plan.test.js`; docs `PURGE_SPEC` references, `API_ENDPOINTS`.
**State (updated 2026-12-27):** `main.js` passes `purge: true`, so `GET /purge/preview` and `POST /purge` are
live and owner-only; bulk delete is live. Contract: [PURGE_SPEC](../backend/PURGE_SPEC.md).
**Disposition:** mounted by decision; the destructive call requires the confirmation phrase
`HAPUS SEMUA DATA OPERASIONAL`.

## Group D — Frontend: configuration, packages, questions management

**What:** `ConfigPages.tsx` (+289), `QuestionList.tsx`, `Paket.tsx`, `Generation.tsx`, `ReviewSoal.tsx`
(−150, review UI removed), `TryoutList.tsx`, `selection.tsx`, `useAction.ts`, `badges.tsx`, mock client and
contracts to match the backend, `check-mock-routes.ts`/`check-routing-flow.ts`. `npm run fixtures`,
`tsc --noEmit` and `vite build` pass with these changes.
**State:** complete enough to build and run; not reviewed by `ui-reviewer`.

## Group E — Documentation

35 files under `docs/` follow Groups A–C and the feature routes. They are the product record for those
groups and are committed together with them or left pending with them.

## Generated / local — never commit

`frontend/tsconfig.tsbuildinfo`, `qa-bulk.mjs`, `qa-bulk-api.mjs`, `qa-paket.png`, `qa-paket-top.png`
(ad-hoc QA output). Add to `.gitignore` or delete by the owner.

## Not a product question, but noted

`backend/scripts/fresh-start.js` requires the PostgreSQL superuser, while `.env` carries `tryoutsim_migrator`,
so it cannot run on this machine as configured.
