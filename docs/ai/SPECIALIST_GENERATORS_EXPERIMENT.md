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

## Run 1 findings and prompt v2

The 3-question run (one per test, 2026-12-25) produced 3/3 but exposed two defects:

- **TKP option gradient.** All four attempts were rejected on `answer_key`: the blind solver
  ordered the options differently at the bottom of the 1–5 scale (D/E or C/D swapped), which is
  a real ambiguity, not judge noise. A replacement slot then passed.
- **TIU stem style.** The stored TIU item ended with the one-word question "Kembalian?" and needed
  one operation, yet the judge accepted it as `medium`. Its `optionJustifications` spelling was
  never checked either.

Prompt v2 (`question_specialist@2`, `central_quality_judge@2`) addresses both:

- TKP doctrine: each adjacent weight pair needs one checkable differentiator; two options a
  reasonable assessor could swap are a defect; weights 1 and 2 must differ clearly; justification
  text is plain standard Indonesian.
- TIU doctrine: full-sentence stem with an explicit question, units and context, no telegram
  style, and `medium`/`hard` may not be reached with a single arithmetic operation.
- Judge: `language` now covers stem completeness plus spelling and word formation in
  `optionRationale`/`optionJustifications`; for TKP, swappable adjacent weights are `options`
  and `answer_key` failures.

## Run 2: 30-question comparison (2026-12-25)

One job, 10 TWK + 10 TIU + 10 TKP, `medium`, `specialist_v1`, concurrency 4.
Job `75884b4a…`: `completed`, `partial: false`, 30 stored, 30/30 at `medium`.

| Measure | `specialist_v1` (run 2) | `reviewed_v1` (baseline) |
|---|---|---|
| Wall-clock | 846.8 s (14.1 min) | 11.2 min for 31 soal |
| Concurrency | 4 | 6 |
| Throughput | 2.13 soal/min · 0.53 per slot/min | 2.77 soal/min · 0.46 per slot/min |
| Stored | 30/30 | 31/31 |
| Generator calls | 58 (1.93 per soal) | not recorded |
| First-attempt PASS | 14/30 (47%) | not recorded |
| Judge rejects | 25 | 7/7/15 per original job |
| Deterministic refusals | 2 `technical_reject` | not recorded |
| Provider failures | 1 `reviewer_error` | not recorded |
| Malformed JSON | 0 | not recorded |
| Tokens | 1 198 060 total (39 935 per soal) | not recorded |

Attempt depth (how many generator calls a slot needed): 1 → 14 slots, 2 → 7, 3 → 6, 4 → 3.
No slot exhausted its four attempts, so no replacement was needed.

Per test (generator calls / judge rejects / produced):

| Test | Calls | Rejects | Stored | Rejects per soal |
|---|---|---|---|---|
| TWK | 17 | 7 | 10 | 0.70 |
| TIU | 17 | 5 | 10 | 0.50 |
| TKP | 24 | 13 | 10 | 1.30 |

Reject reasons by dimension (a reject may cite more than one): `options` 10, `language` 10,
`answer_key` 9, `difficulty` 8, `explanation` 5.

Prompt v2 effect on the two run-1 defects:
- TIU stems are now full sentences with an explicit question and units (samples: discount-then-tax,
  three-sack profit, reverse percentage). No one-word stems survived.
- TKP still draws most rejects, but every slot passed within its four attempts; the judge keeps
  finding swappable adjacent weights, which is the intended behaviour rather than noise.

Caveat: the earlier baseline ran with concurrency 6 and was not re-run on that corpus, so
wall-clock there is reported normalised per slot.

## Run 3: head-to-head (2026-12-25)

Same corpus, same request (`count: 30`, `medium`, TWK/TIU/TKP 10 each), same concurrency 4,
only `workflow` different. `reviewed_v1` job `543660d0…` produced 30/30 and its questions were
deleted after measurement; the specialist batch from run 2 is still in the bank.

| Measure | `specialist_v1` | `reviewed_v1` |
|---|---|---|
| Wall-clock | 846.8 s (14.1 min) | 659.5 s (11.0 min) |
| Throughput | 2.13 soal/min (0.53/slot) | 2.73 soal/min (0.68/slot) |
| Stored | 30/30 | 30/30 |
| Generator calls | 58 (1.93/soal) | 41 (1.37/soal) |
| First-attempt PASS | 14/30 (47%) | 20/30 (67%) |
| Reviewer rejects | 25 | 11 |
| Deterministic refusals | 2 | 0 |
| Provider failures | 1 | 0 |
| Malformed JSON | 0 | 0 |
| Tokens | 1 198 060 (39 935/soal) | ≥282 914 generator-only (9 430/soal) |
| Attempt depth 1/2/3/4 | 14/7/6/3 | 20/9/1/0 |

Per test (calls / rejects / stored):

| Test | specialist_v1 | reviewed_v1 |
|---|---|---|
| TWK | 17 / 7 / 10 | 16 / 6 / 10 |
| TIU | 17 / 5 / 10 | 11 / 1 / 10 |
| TKP | 24 / 13 / 10 | 14 / 4 / 10 |

`reviewed_v1` does not record reviewer usage on the legacy path, so its token figure is a lower
bound: one reviewer call per attempt is missing from it.

Output spot-check (all 30 stored per workflow): stems `<60` chars 0 vs 1, stems ending in `?`
16 vs 14, items about discounts 4 vs 5, repeated four-word openings 4 vs 4, distinct TKP
openings 9 vs 9. `reviewed_v1` stored a bare arithmetic item ("Hitung: (36 + 14) × 3 − 48 ÷ 6 + 9")
that the specialist judge's language rule rejects; the specialist batch had no short stems.

## Verdict

`reviewed_v1` is the better pipeline on this data: same 30/30 stored, 25% less wall-clock,
33% fewer generator calls, and no provider or deterministic failures. It also spends roughly
half the tokens per question even after counting its unrecorded reviewer call, because the
specialist path adds a blind-solver call plus a judge call for every candidate.

The specialist path buys a stricter quality floor, not better sampled content: 47% first-attempt
PASS, a judge that refuses one-word stems and ungrammatical justification text, and a
server-recomputed difficulty band. Diversity metrics are indistinguishable between the two.

Recommendation: keep `reviewed_v1` as the production path, and port only the cheap parts of the
experiment into it (the judge's language/stem rule and the swappable-TKP-weights rule). Merging
`specialist_v1` as a second runner is not justified by these numbers.

## Run 4: reviewer v2 validation (2026-12-25)

The port was executed: `question_review@2` adds the language rule (full-sentence stem with an
explicit question, no telegram style, standard spelling in stem/options/explanation/justifications)
and the TKP adjacent-weight differentiator rule (swappable weights are `answer_key` + `option`
failures). Job `030d36f2…`, same corpus and concurrency, produced 30/30 and its questions were
deleted after measurement.

| Measure | `question_review@1` (run 3) | `question_review@2` (run 4) |
|---|---|---|
| Wall-clock | 659.5 s (11.0 min) | 1 097.2 s (18.3 min) |
| Generator calls | 41 (1.37/soal) | 54 (1.80/soal) |
| First-attempt PASS | 20/30 | 11/30 |
| Reviewer rejects | 11 | 22 |
| Rejects citing language | 0 (no such category) | 12 |
| Rejects citing answer_key / difficulty / option | 3 / 8 / 5 | 11 / 10 / 7 |
| Deterministic refusals | 0 | 1 (`schema_violation`) |
| Provider failures | 0 | 1 |
| Generator tokens | ≥282 914 | 383 527 (12 784/soal) |
| Stems under 60 chars | 1 | 0 |
| Stems ending in `?` | 14 | 20 |

The language defect is closed: no stored stem is a telegram fragment, and 12 candidates were
rejected purely for language before storage. The price is visible: rejects doubled, generator
calls rose 32%, wall-clock rose 66% because regeneration now happens for a quality reason the old
reviewer ignored.

Even so, the ported reviewer stays cheaper than the specialist pipeline per candidate: one
reviewer call per attempt instead of a blind solver plus a judge, and 12.8k generator tokens per
stored item against 39.9k. The conclusion stands — keep `reviewed_v1` as the production path with
`question_review@2`, and keep `specialist_v1` as an experiment branch.

## Run 5: contract failures and prompt v5 (2026-12-25)

The reviewed job in run 4 logged one `schema_violation`. History over the whole database: 3 of
440 generator calls (0.7%) failed the v4 contract, all three structural rather than model drift.

| Reason | Count | Cause |
|---|---|---|
| `option_rationale_missing` | 1 | TKP candidate carried its justifications only inside `answerKey.optionJustifications`, exactly where the v4 template's TKP key example puts them, and omitted the question-level `optionRationale` the contract also requires |
| `visual_spec_option_glyph` | 1 | option letter written inside `visualSpec` |
| `visual_spec_sequence_glyph` | 1 | option letter written inside the `visualSpec` sequence |

The v4 prose asked for `optionRationale` for "setiap soal" but never said it was also mandatory for
TKP, while the TKP key example showed the same content under `answerKey`. Nothing told the model to
write it twice, so a candidate could satisfy the example and fail the contract. The visualSpec
example likewise invited a letter where the glyph vocabulary expects a shape.

Fix, prompt-only, contract unchanged (`question.twk_2026@5`): `optionRationale` is stated as
mandatory for every test, TKP must repeat the same sentence in `answerKey.optionJustifications`, and
`visualSpec` forbids option letters or labels. v4 stays selectable for a job already on it; new jobs
record `@5` (`PROMPT_SPECIFICATION.md` §2, §3.1; AUD-113).

Verification: a 3-item TKP job on `@5` produced 3/3 in 292 s with zero `schema_violation`
(`generatorPromptVersion: question.twk_2026@5`, `reviewerPromptVersion: question_review@2`), and
all three stored candidates carried A–E in `optionRationale` and `answerKey.optionJustifications`.
Its two rejects were judge reasons, one of them the new language rule catching "Tindakan paling tepat?".

## Run 6: TKP key text derived from the rationale (2026-12-25)

Prompt v5 asked TKP to write the same five sentences twice, and the smoke run showed the model
writing two different versions of each one: acceptable to the contract, but two sources of truth for
the same weight. The Product Owner chose derivation.

- `normalizeReviewedCandidate` copies `optionRationale` A–E into `answerKey.optionJustifications` for
  TKP and ignores whatever key text the candidate supplied (AUD-114).
- `question.twk_2026@6` stops asking for the field: the TKP key example carries only `optionScores`,
  `unansweredScore` and `maxScore`.
- Stored keys, V-13 and every downstream read are unchanged; `@5` and earlier stay selectable for a
  job already on them.

Verified by tests and by a TKP smoke job, then the smoke questions were deleted.

## Verification

`node --test test/specialist-generation.test.js` (7 tests): judge verdict rules,
both prompt sets, deterministic gate before judge, regeneration feedback,
no re-run of a stored PASS. Related suites: `generation-pipeline.test.js`,
`generation-reviewed.test.js`, `generation-recovery.test.js`,
`generation-reviewed-db.test.js`, `d4-generation.test.js`,
`d4-provider-client.test.js`, `question-candidate.test.js`,
`review-prompts.test.js`. The reviewer-v2 change ran 69 tests across
`review-prompts`, `generation-reviewed`, `generation-reviewed-db`,
`generation-pipeline`, `generation-recovery`, `specialist-generation` and
`d4-generation`; all pass.
