# Question Generation

Canonical source for the **generation pipeline**: how a request becomes questions in the Bank Soal.
Referenced by [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §6 and
[PRD.md](../product/PRD.md) §9.5 (FR-G1…FR-G8).

The prompt text is canonical in [PROMPT_SPECIFICATION.md](./PROMPT_SPECIFICATION.md); the provider
interface in [AI_PROVIDER_ARCHITECTURE.md](./AI_PROVIDER_ARCHITECTURE.md); the validation rules in
[AI_VALIDATION.md](./AI_VALIDATION.md). This file owns the pipeline and its failure taxonomy; the
backend execution lives in [GENERATION_JOBS.md](../backend/GENERATION_JOBS.md).

---

## 1. Pipeline

AI is **one way to put a question in the bank**, not a separate management system (Product Owner
2026-11-14). A question that passes the technical checks is stored `active` immediately — no draft, no
review, no approval, no sampling.

```mermaid
flowchart LR
  R[Request: competencies, difficulty, count] --> J[Create job (backend background)]
  J --> B[Batch questions]
  B --> P[Provider chat]
  P --> C{Answer parses as a question list?}
  C -->|no| F[batch failed · schema_violation]
  C -->|yes| V[per question, independently: validation §5]
  V -->|pass| LIVE[inserted active · dynamicEligible=1]
  V -->|fail| REJ[rejected · no question row · failing checks reported]
```

1. **Request** names `competencyIds` (leaves), `difficulty`, `count`.
2. **Job** records `providerId`, `modelId` (the global model), `promptTemplateId`, `promptVersion`,
   `generationId`.
3. **Batching** splits `count` into batches sized so a prompt fits the model's `maxContextTokens`
   ([AI_PROVIDER_ARCHITECTURE.md](./AI_PROVIDER_ARCHITECTURE.md) §6); a batch is the unit of retry and
   of failure.
4. **Every valid question is stored `active`** with a complete `provenance` block. Regenerating creates
   a **new** question whose `generationId` differs; it never mutates the old one in place.
5. **The pipeline runs without the browser.** The user may navigate away or close it; the job continues
   on the backend and the outcome reaches the user through the notification centre
   ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §1,
   [NOTIFICATION_SPECIFICATION.md](../backend/NOTIFICATION_SPECIFICATION.md) §2).

## 2. Provenance on arrival

Each stored question pins: provider, model, prompt template + version, generation id, **batch id**,
timestamp. This is the `provenance` block of
[QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §2, stored for traceability only —
it is never shown in the UI and never filters the bank. The provider/model values are **reported
metadata** from the configured call, not proof of the model that answered. The official-claim
prohibition (§2.1, V-12) runs on every question.

## 3. Validation on arrival

The validation run of [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5 executes
on **every** generated question, exactly as it does for a manually written one. Rules that block and
rules that only warn are listed there; the AI-side view of those rules is
[AI_VALIDATION.md](./AI_VALIDATION.md).

- A question that passes is **stored `active` and eligible at once** (FR-G3, US-B6).
- A question that fails a blocking check is **not stored**: no `question` row is written, and the
  refusal is counted `rejected` with the failing check ids, so the user can see why and regenerate.
- **Each question is validated and written on its own.** One failing question never prevents another
  from being stored, and a question is never half-written: its row, its first version and its validation
  record commit together.
- **No sampling gate exists.** There is no batch summary waiting for a decision.

## 4. Job report counts

Canonical definitions ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §3 uses the same words):

| Count | Meaning |
|---|---|
| `produced` | questions validated and stored (`active`) |
| `rejected` | candidates that were read and failed a blocking check |
| `failed` | batches whose answer could not be processed at all |
| `unparsed` | candidates present in a batch that could not be identified as a question |

A candidate the parser cannot identify is **`unparsed`**, never `rejected`; a batch that is not a
question list at all is **`failed`**, never `rejected`.

## 5. Batching, partial output

- Progress shows batches done/total (FR-G2, US-B1).
- A batch's answer is processed question by question; a question that fails is skipped, the rest are
  stored.
- **Partial output is first-class.** A job that fails on batch 3 of 5 keeps the questions of batches 1–2
  and reports per-batch counts `partial: true`.
- **No pause, no resume, no cancel.** A running job runs to completion
  ([GENERATION_JOBS](../backend/GENERATION_JOBS.md) §2).

## 6. Failure taxonomy (canonical ids)

| Category | Meaning | Retry? |
|---|---|---|
| `timeout` | provider exceeded `timeoutMs` | yes |
| `auth` | 401/403 — key rejected | no (until key fixed) |
| `rate_limit` | 429 | yes, honouring retry cap |
| `malformed_json` | non-JSON or wrong schema despite contract | yes (regenerate) |
| `schema_violation` | JSON parsed but not a usable question list | yes (regenerate) |
| `provider_error` | any other provider/transport failure | yes |
| `interrupted` | the app stopped while the batch was in flight | yes (explicit retry, §7) |

The raw response is always viewable (FR-G6), scrubbed. `malformed_json` and `schema_violation` are
distinct: one is "not JSON", the other is "JSON of the wrong shape"
([AI_VALIDATION.md](./AI_VALIDATION.md)).

**Retry is always on the same provider and model.** There is no automatic fallback
([AI_PROVIDER_ARCHITECTURE.md](./AI_PROVIDER_ARCHITECTURE.md) §7).

## 7. Interruption and restart

A provider request cannot be resumed mid-flight, and the product never claims otherwise.

On restart the backend inspects leftover jobs ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §5):

| Situation | Action |
|---|---|
| Batch had not been sent when the app stopped | Safe to resume: the batch starts normally |
| Batch was in flight, no response recorded | Batch marked `interrupted`; **no retry is attempted automatically**; the user is offered "coba lagi" |
| Batch completed before the stop | Its questions are kept — no duplicate is created on retry |

Duplicate protection is the `contentHash` check on insertion (V-08), run under a transaction-scoped
advisory lock shared by every insert path
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §7.1), so a retried batch can
never double-insert a question it already produced.

## 8. Regeneration and repair

Regenerating one question issues a new job with `count: 1` and the original's parameters; the result is
a **new** question row, and it carries `regeneratesQuestionId` in its provenance pointing at the
original. The original is kept (or archived by the user), so no provenance record is overwritten and
the two are never conflated as one question ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §3).

A repaired question (edited after a failed validation or a report) is **not** a regeneration: it keeps
its id and gets a new `contentVersion`; a passing edit returns it to `active`
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §6.4).
