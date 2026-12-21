# AI Output Validation

Canonical source for the **AI-output-specific** guardrails applied to provider responses before they
enter the question data model. The question-validation rules (V-00…V-13 and the official-claim rule)
are canonical in [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5 and are **not**
restated here.

This file is deliberately narrow, to avoid duplicating the schema: it owns only the **parse and shape
checks on the raw provider payload**.

---

## 1. Pipeline position

AI questions run the **same validation run as manual questions**
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5). There is no AI-only
quality rating, no consistency layer and no sampling gate (Product Owner 2026-11-14): a question that
passes the running checks is stored `active` at once, and one that fails is not stored.

This file owns the parse/shape sub-steps the pipeline applies to the provider's answer *before* the
question record is built (§2–§3). Anything schema-level lives in the question specification.

## 2. Parse

- Accept the object, or a fenced ```` ```json ```` block per
  [PROMPT_SPECIFICATION.md](./PROMPT_SPECIFICATION.md) §4.
- Failure → the batch is `failed` with category `malformed_json`. The raw response is kept (scrubbed)
  so the user can see what the model produced.

## 3. Structural shape checks

| ID | Check | Failure category |
|---|---|---|
| AI-01 | top-level object, `questions` is a non-empty array | batch `failed`, `schema_violation` |
| AI-02 | each item has `stem`, `options` (array of `{key,text}`), `explanation`, and **exactly one** of `answerKey` (TWK/TIU: an option key) or `optionScores` (TKP: object keyed by option `key`) | item `unparsed` |
| AI-03 | the TKP `optionScores` keys equal the `options` keys; a TWK/TIU item carrying `optionScores`, or a TKP item carrying `answerKey`, fails | item `rejected` (V-06) |
| AI-04 | option keys are a subset of `A..E`, distinct | item `rejected` (V-02) |
| AI-05 | no `optionScores` value is negative or non-numeric | item `rejected` (V-06) |
| AI-06 | a TKP item's `optionJustifications` keys equal its `optionScores` keys, each a non-empty string; a TWK/TIU item carries none ([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §1.2, V-13) | item `rejected` (V-13) |
| AI-07 | no official claim (§5.2), in the stem, options, explanation or justifications | item `rejected` (V-12) |
| AI-08 | `difficultyProposal` (if present) is exactly `easy`/`medium`/`hard`, and `competencyId` is a real leaf from the requested set | item `rejected` (V-01b / V-05) |

**`unparsed` vs `rejected`.** An item the shape checks cannot identify as a question (AI-02) is
`unparsed`; it is not counted as rejected because no validation was attempted on it. An item that is a
recognisable question but violates a blocking rule is `rejected` with the check id.

**One item never blocks another.** Each item is validated and stored on its own; an item's failure
leaves no row behind ([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §3).

**AI-08 note.** `difficultyProposal` becomes `difficulty.aiInitial`
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1.1). A proposal outside the
requested competency set is a failure, not a re-tag: the pipeline never relabels a question to whatever
the model produced.

## 4. Prohibition check on AI text outside questions

The same official-claim rule (V-12) runs on:

- **material drafts** ([MATERIAL_SPECIFICATION.md](../examination/MATERIAL_SPECIFICATION.md) §6 M-05);
- **recommendation notes** ([RECOMMENDATION_ENGINE.md](./RECOMMENDATION_ENGINE.md) §6): no official
  claim, no numeric claim absent from the supplied evidence, no competency outside the input set.

A failed check discards the AI text and keeps the deterministic content; it never blocks a result screen.

## 5. What this file does NOT do

- It does **not** assign a lifecycle state (that is [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §3).
- It does **not** run a model quality rating or sampling — neither exists in the current product.
- It does **not** judge TKP "correctness" (attainment only, [SCORING_METHODOLOGY.md](../examination/SCORING_METHODOLOGY.md) §9).
- It does **not** define weakness/recommendation logic ([RECOMMENDATION_ENGINE.md](./RECOMMENDATION_ENGINE.md)).
- It does **not** retry or fail a job ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md)).
