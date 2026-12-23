# Specialist Generators + Central Quality Judge — experiment

Branch: `experiment/specialist-generators-judge` (from `c3bcc51`). Experimental only;
`reviewed_v1` on `main` is untouched, and no production workflow or prompt is
changed by this branch.

## Architecture

Three specialist generators (`backend/src/prompts/specialist.v1.js`) reuse the
`question.twk_2026@4` contract verbatim and append one doctrine per test:

- TWK — constitutional / kebangsaan facts, concept-based distractors, no invented law.
- TIU — verbal / numerical / figural item rules, exact calculation or formal logic.
- TKP — concrete public-service situation, graded 1–5 weights, justification per option.

One central Quality Judge (`backend/src/prompts/central-judge.v1.js`) handles all
three tests with a single standard: independent solve, key truth, key↔explanation
consistency, every option, leaf competency fit, K1/K2/K3 or K3' difficulty band,
language clarity, and visual/`visualSpec` suitability. It emits only `PASS` or
`REJECT` plus per-dimension checks, issues and repair instructions; it never
rewrites the answer key, explanation, rationale or asset. The blind solver call
reuses `question_review@1`'s `buildSolverMessages`, so the judge's decision is
grounded in an answer-independent solve.

`judgeVerdict` (`backend/src/domain/generation-pipeline.js`) parses that verdict,
recomputes the difficulty band from the solver's K scores, and requires a clean
check for every dimension before PASS. A malformed verdict is a `failed` attempt.

## Deterministic gates and regeneration

Order per slot attempt:

1. Specialist generator → candidate normalized by the v4 contract.
2. Deterministic validation before the judge (`crossAgentDuplicate` + `prepareDraft`):
   V-15a–c, V-16, schema and technical checks. A refusal writes
   `technical_reject` or `duplicate` and spends no solver/judge tokens.
3. Blind solver → central judge → server-computed verdict.
4. Transactional `storeDraft` re-validates inside the store transaction.

A REJECT sends the judge's instructions and issue details plus the refused
candidate back to the same specialist generator; the new candidate passes every
gate from the start. `MAX_ATTEMPTS = 4` and `MAX_REPLACEMENTS = 1` are shared
with `reviewed_v1`. `generation_attempt` stays append-only; a `stored` event
makes a slot terminal, so restart and retry never regenerate a PASS.

Concurrency is backend-controlled with `GENERATION_SPECIALIST_CONCURRENCY`
(default 4), one shared worker pool across TWK/TIU/TKP slots. Deterministic
default for the existing `reviewed_v1` runner remains `GENERATION_SLOT_CONCURRENCY = 1`.

`generation_job_workflow_version_check` accepted only `legacy` and
`reviewed_v1`, so the first live run failed with SQLSTATE `23514`. Migration
`20261223000002_generation_specialist_workflow` widens the accepted set by one
value; no row is rewritten and no other constraint changes.

## Opt-in API and metrics

`POST /api/v1/generation-jobs` accepts an optional `workflow: "specialist_v1"`
alongside the existing `difficulty` / `difficultyMix` request. Omitting it keeps
`reviewed_v1`. `GET /generation-jobs/:id` and `/attempts` return the same report
shape for both event-log workflows.

Experiment metrics come from the append-only attempt log and provider `usage`
counts recorded on `generated` (`usage`), `reviewed` (`solverUsage`,
`judgeUsage`) events:

- PASS / produced / stored-in-bank counts; rejection and malformed JSON rates.
- Regenerations per soal (`attemptNo > 1`) and replacement count.
- Prompt/completion/total token usage per stage.
- Generation, solver and judge latency (from `createdAt` deltas).
- Answer-key and explanation quality (judge check `answer_key` / `explanation`).
- `byDifficulty` and `byCompetency` distributions from the job report.

`usage` is metric-only and never enters the JobReport wire payload.

## Comparison baseline (`reviewed_v1`, measured)

Three jobs producing 110 active questions: 155.1 min wall-clock total, with
~93.8 min spent before the `max_tokens` truncation bug was removed. After the
fix: 31 questions in 11.2 min (~2.77/min, ~130 s per 6-slot wave). Stored across
those jobs: TWK 15/30, TIU 20/35, TKP 44/45, then top-ups 15/15, 15/15, 1/1.
Reject/fail counts for the original jobs: TWK rej=7 fail=122, TIU rej=7
fail=143, TKP rej=15 fail=155.

## Smoke run (2026-12-23)

One TIU / `TIU.NUMERIK.BERHITUNG` / medium job, `workflow: "specialist_v1"`:

| Measure | Value |
|---|---|
| Wall-clock | 20:12:36 → 20:14:23 (107 s) |
| Attempts | `generated`, `reviewed:pass`, `stored` (one each) |
| Judge | `PASS`, band `medium` (K1+K2+K3 = 3/3), all 7 checks pass, no issues |
| Tokens | generator 5 311; solver 4 508; judge 10 024; total 19 843 |
| Stored | `q-6f646699…`, `difficultyAiInitial` = medium, `lifecycle` = active |

## Verification

`node --test test/specialist-generation.test.js` (7 tests): judge verdict rules,
both prompt sets, deterministic gate before judge, regeneration feedback,
no re-run of a stored PASS. Related suites: `generation-pipeline.test.js`,
`generation-reviewed.test.js` (57 pass), `generation-recovery.test.js`,
`generation-reviewed-db.test.js` (9 pass), `d4-generation.test.js`,
`d4-provider-client.test.js`, `question-candidate.test.js`,
`review-prompts.test.js` (18 pass).
