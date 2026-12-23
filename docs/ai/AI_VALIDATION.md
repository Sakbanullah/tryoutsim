# AI Output Validation

Canonical source for the **AI-output-specific** guardrails applied to provider responses before they
enter the question data model. The question-validation rules (V-00…V-17 and the official-claim rule)
are canonical in [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5 and are **not**
restated here.

This file owns the **independent review gate** (§1.1), the **parse and shape checks on the raw provider
payload** (§2–§3), and the AI-text prohibition check (§4). The ordered storage gate itself is
[QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §3.

---

## 1. Pipeline position

A generated question is stored only after the ordered gate of
[QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §3: **independent review** (solver → auditor, §1.1),
the **recomputed difficulty band** check, the **technical validation run** shared with manual questions
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5, including V-15a/b/c,
V-16 and V-17), and the final duplicate check. Only a pass across all layers writes a `question` row.

There is still **no human approval and no human sampling** (Product Owner 2026-11-14,
[AUDIT.md](../AUDIT.md) AUD-95). The review gate added on 2026-12-23 ([AUDIT.md](../AUDIT.md) AUD-110)
is **automated**: it is a model reviewer with independent contexts, not a user-facing review step and
not a batch queue.

This file owns the review gate and the parse/shape sub-steps the pipeline applies to the provider's
answer *before* the question record is built (§2–§3). Anything schema-level lives in the question
specification.

### 1.1 Independent review (solver → auditor)

Every candidate is reviewed by the **same global model as the generators, in separate contexts**
([PROMPT_SPECIFICATION.md](./PROMPT_SPECIFICATION.md) §2.1). Two calls, in this order:

| Call | Sees | Returns |
|---|---|---|
| **Solver** | stem, options (and their assets), test, competency, **target** difficulty, rubric anchors. **Never** the answer key, `optionScores`, the explanation, the generator's difficulty claim, the generator identity or its provenance | `selectedOption` (TWK/TIU) or `tkpRanking` (TKP), `reasoning`, and `k1`/`k2`/`k3` scores with reasons |
| **Auditor** | the full candidate (key, explanation, weights and justifications) **plus** the solver's result, the test/competency and the target difficulty | `decision` `PASS`/`REJECT`, `issues[]` with a category (`answer_key`, `explanation`, `option`, `ambiguity`, `difficulty`, `other`) and a detail, and `instructions[]` for regeneration |

Rules:

1. **The solver never sees the key.** This is what makes the comparison meaningful; a solver that saw
   the key could only agree with it.
2. **The auditor decides, the main process computes the band.** The auditor may state a band, but the
   pipeline **recomputes** `k1+k2+k3` (K3′ for TKP) from the reviewer's integer scores and derives the
   band (0–2 `easy`, 3–4 `medium`, 5–6 `hard`,
   [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1.1.1). A reviewer-supplied
   total or band is never accepted.
3. **PASS requires all layers:** reviewer `PASS` **and** recomputed band `===` the slot's target
   difficulty **and** a passing technical validation — including the deterministic explanation
   (V-15a/b/c), visual-presence (V-16) and visual-spec (V-17) gates — **and** the final duplicate
   check ([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §1).
4. **A reject is actionable.** `issues[]` and `instructions[]` are carried into the next attempt's
   generation prompt, so a regeneration is a fresh full candidate rather than a paraphrase.
5. **The reviewer output is parsed as strictly as generation output.** A non-JSON or out-of-shape
   reviewer answer is a `failed` attempt (§2, §3); a fabricated or non-integer `k1`/`k2`/`k3` is
   refused, never coerced to a band.
6. **No reviewer verdict is stored as question content.** The decision and its raw refs live on the
   `generation_attempt` row ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §4).
7. **Review does not change scoring.** A question's stored answer key and weights are exactly the
   generator's; the reviewer accepts or refuses the candidate, it never rewrites the key or the option
   weights.
8. **Deterministic gates do not repair.** V-15a/b/c, V-16 and V-17 refuse an inconsistent candidate;
   they never rewrite the `explanation`, the key, the option text or an asset, and never replace a
   missing illustration with generated markup. The refusal's issues regenerate the slot.

## 2. Parse

- Accept the object, or a fenced ```` ```json ```` block per
  [PROMPT_SPECIFICATION.md](./PROMPT_SPECIFICATION.md) §4.
- Failure → the batch is `failed` with category `malformed_json`. The raw response is kept (scrubbed)
  so the user can see what the model produced.

## 3. Structural shape checks

| ID | Check | Failure category |
|---|---|---|
| AI-01 | top-level object, `questions` is a non-empty array | batch `failed`, `schema_violation` |
| AI-02 | each item has `stem`, `options` (array of `{key,text}`), and **exactly one** of `answerKey` (TWK/TIU: an option key) or `optionScores` (TKP: object keyed by option `key`). A v2/v3 item also carries `explanation`; a v4 item carries `optionRationale` instead, which the server composes into one `explanation` | item `unparsed` |
| AI-03 | the TKP `optionScores` keys equal the `options` keys; a TWK/TIU item carrying `optionScores`, or a TKP item carrying `answerKey`, fails | item `rejected` (V-06) |
| AI-04 | option keys are a subset of `A..E`, distinct | item `rejected` (V-02) |
| AI-05 | no `optionScores` value is negative or non-numeric | item `rejected` (V-06) |
| AI-06 | a TKP item's `optionJustifications` keys equal its `optionScores` keys, each a non-empty string; a TWK/TIU item carries none ([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §1.2, V-13) | item `rejected` (V-13) |
| AI-07 | no official claim (§5.2), in the stem, options, explanation or justifications | item `rejected` (V-12) |
| AI-08 | `difficultyProposal` (if present) is exactly `easy`/`medium`/`hard`, and `competencyId` is a real leaf from the requested set | item `rejected` (V-01b / V-05) |
| AI-09 | a v4 item's `optionRationale` has exactly the five `A..E` keys, each a non-empty string; it carries no `explanation` | item `rejected` (`schema_violation`) |
| AI-10 | a v4 item's `needsVisual` is a boolean; when `true` it carries a `visualSpec` from the closed vocabulary, and the item carries no raw `assets`/`stemAsset`/`optionAssets` SVG | item `rejected` (`schema_violation`) |
| AI-11 | the composed explanation contains no self-correction marker (V-15a), names exactly the key's top option (V-15b), and quotes that option's text (V-15c) | item `rejected` (V-15a/b/c) |
| AI-12 | a visual stem or `visualSpec` has the asset it claims (V-16), and a `visualSpec` agrees with the key and the server render (V-17) | item `rejected` (V-16/V-17) |

AI-09…AI-12 are the **v4 contract and its deterministic follow-through**. The server, not the model,
composes `explanation` from `optionRationale`; the renderer, not the model, produces the SVG. The
model's raw explanation and raw SVG are never trusted. A v3 job in flight keeps the v3 contract and
skips AI-09/AI-10 and V-15a/b/c; the v4 job uses them ([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §5).

**Outcome mapping.** In the `reviewed_v1` workflow these checks are part of the technical validation that
follows a reviewer PASS: a failure records `technical_reject` on the attempt and the slot regenerates
([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §4). In legacy
jobs an item the shape checks cannot identify (AI-02) is counted `unparsed`, and a recognisable question
that violates a blocking rule is `rejected` with the check id; those two words belong to the legacy
report only ([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §4 and §6).

**One candidate never blocks another.** Each slot is validated and stored on its own; a refused
attempt leaves no question row behind ([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §3).

**AI-08 note.** `difficultyProposal` becomes `difficulty.aiInitial`
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1.1). A proposal outside the
requested competency set is a failure, not a re-tag: the pipeline never relabels a question to whatever
the model produced. In `reviewed_v1` the difficulty label is **planned per slot** and the generator's
claim is not authoritative: the band recomputed from the reviewer's scores must equal the planned label
([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §1).

## 4. Prohibition check on AI text outside questions

The same official-claim rule (V-12) runs on:

- **material drafts** ([MATERIAL_SPECIFICATION.md](../examination/MATERIAL_SPECIFICATION.md) §6 M-05);
- **recommendation notes** ([RECOMMENDATION_ENGINE.md](./RECOMMENDATION_ENGINE.md) §6): no official
  claim, no numeric claim absent from the supplied evidence, no competency outside the input set.

A failed check discards the AI text and keeps the deterministic content; it never blocks a result screen.

## 5. What this file does NOT do

- It does **not** assign a lifecycle state (that is [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §3).
- It does **not** run a sampling gate or any human review — neither exists; the review gate of §1.1 is
  automated and internal.
- It does **not** retune or re-weight a candidate: the reviewer's verdict gates storage only, and the
  stored key/weights are the generator's ([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1.2).
  The deterministic V-15/V-16/V-17 checks also refuse, never repair: no explanation rewrite, no key
  substitution, no generated placeholder asset.
- It does **not** judge TKP "correctness" (attainment only, [SCORING_METHODOLOGY.md](../examination/SCORING_METHODOLOGY.md) §9).
- It does **not** define weakness/recommendation logic ([RECOMMENDATION_ENGINE.md](./RECOMMENDATION_ENGINE.md)).
- It does **not** retry or fail a job ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md)).
