# Generation Jobs

Canonical source for the question-generation **job lifecycle and execution model**, and for how a job
behaves across navigation, browser close and app restart. The AI-output pipeline (plan → generate →
review → validate → store) is [QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md); this file is the
**backend job** that runs it. New jobs run workflow `reviewed_v1`; pre-existing jobs keep the legacy
batch runner (§7).

---

## 1. Job model (`reviewed_v1`)

A job asks for **N questions for a competency set** (FR-G1). The backend plans **N original slots**
(each pinned to one agent, one competency and one difficulty label,
[QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md) §1) and drives each slot independently through
at most 4 attempts, plus at most one replacement slot per exhausted original slot.
`backend/src/domain/generation-pipeline.js` is the pure state machine (`planSlots`, `deriveSlot`,
`scoreDifficulty`, `summarizeReviewedJob`); the runner writes the rows.

```mermaid
sequenceDiagram
  participant API
  participant Job
  participant Slot as Slot runner
  participant Gen as Generator agent A/B
  participant Rev as Reviewer (solver → auditor)
  participant DB
  API->>Job: create(job, difficulty or difficultyMix)
  Job->>DB: plan slots (generation_job.difficultyPlanJson)
  loop each slot until stored or exhausted
    Job->>Gen: attempt n, generator prompt v4 (+ regeneration context; v3 in flight)
    Gen-->>Job: candidate
    Job->>DB: generation_attempt(kind=generated, candidateJson, rawResponseRef)
    Job->>Rev: solver call (stem/options only)
    Rev-->>Job: selected option / ranking, k1,k2,k3
    Job->>Rev: auditor call (full candidate + solver result)
    Rev-->>Job: PASS | REJECT + issues
    Job->>Job: recompute band from k1/k2/k3
    alt reviewer PASS and band == target and technical validation and unique
      Job->>DB: insert question + version + validation + attempt(kind=stored) — one tx
    else refused
      Job->>DB: generation_attempt(kind=reviewed/reject | technical_reject | duplicate | failed)
    end
  end
  Job->>DB: job completed + counts
  Job->>DB: notification (NOTIFICATION_SPECIFICATION §2)
```

**Only PASS reaches the bank.** A `reviewed` reject, a `technical_reject`, a `duplicate` or a `failed`
attempt leaves **no** `question` row; it writes one refusal event and moves to the next attempt. Only an
edit of an existing question stores a failed version, as `quarantined`
([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §6.4). There is no human approval and
no sampling stage ([AUDIT.md](../AUDIT.md) AUD-95 retained; review gate AUD-110).

**Execution is server-owned.** The job runs in the backend process, not in the browser. The user may
navigate anywhere in the app or close the browser; the job is unaffected, and its outcome is delivered
through the in-app notification centre ([NOTIFICATION_SPECIFICATION.md](./NOTIFICATION_SPECIFICATION.md)
§2 `generation_completed` / `generation_failed`).

## 2. Status model

| status | meaning |
|---|---|
| `queued` | created, no slot started |
| `running` | at least one slot in flight |
| `completed` | every slot reached a terminal state and at least one question was stored; may be `partial` (§3) |
| `failed` | no slot stored: every original slot (and its replacement, if any) exhausted its attempts, or the job could not start |
| `interrupted` | the app stopped while at least one call was in flight and could not be resumed safely (§5) |

```ts
type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted';
```

- The set is **closed**; a new status is an API-contract change recorded in
  [../AUDIT.md](../AUDIT.md).
- `interrupted` is not a terminal failure: it always carries a retry action (§5).
- **No pause, no resume, no cancel.** MVP generation jobs support none of the three
  (Product Owner decision, 2026-11-08). A running job runs to completion; the user may navigate away or
  close the browser and the job continues (§1). This is unrelated to the **exam-session** clock, which
  does pause and resume ([SCORING_METHODOLOGY](../examination/SCORING_METHODOLOGY.md) §8.1) — that
  behaviour is unchanged.
- There is no cancel route, no `cancelling` status and no cancelled attempt state. Attempts end
  `stored`, or refused (`reviewed`/`technical_reject`/`duplicate`/`failed`) and then regenerate.
- An attempt carries `failureCategory` from [QUESTION_GENERATION](../ai/QUESTION_GENERATION.md) §6 only
  when it is a `failed` attempt.

## 3. Output, partial results and reporting

```ts
type JobReport = {
  jobId: string;
  workflowVersion: 'legacy' | 'reviewed_v1';
  status: JobStatus;
  requested: number;            // original slots planned (= count)
  created: number;              // generator returned a candidate (generated events)
  approved: number;             // independent review recorded PASS after band match
  produced: number;             // slots with a stored event — questions in the bank
  rejected: number;             // attempts refused by review, technical validation or duplicate
  failed: number;               // attempts whose generation/transport failed
  regenerationAttempts: number; // generated events with attemptNo > 1
  partial: boolean;             // produced > 0 and produced < requested
  byAgent?: Record<'A' | 'B', number>;        // stored questions per generating agent
  byCompetency?: Record<string, number>;      // stored questions per competency
  byDifficulty?: Record<string, number>;      // stored questions per planned difficulty
  questions: Array<{ questionId: string; stem: string; lifecycle: string;
                     slotIndex: number; attemptNo: number; agent: 'A' | 'B' }>; // stored only
};
```

- Stored questions are `active` (never `draft`) with provenance-on-arrival (BR-Q1)
  ([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §3, §6.2).
- **`requested`, `created`, `approved`, `produced`, `rejected`, `failed`, `regenerationAttempts` are the
  canonical counts** ([QUESTION_GENERATION](../ai/QUESTION_GENERATION.md) §4). The same words are used
  by the API, the frontend and this document. `byAgent`/`byCompetency`/`byDifficulty` carry only
  non-zero keys.
- **Partial output is kept and reported.** A slot that never stored anything never discards another
  slot's stored question; the job report carries `partial: true` and the grouped counts.
- **No token, cost or rate reporting.** The job view shows status, counts, attempts and failures only
  ([AI_PROVIDER_ARCHITECTURE](../ai/AI_PROVIDER_ARCHITECTURE.md) §9).
- `partial` is false when nothing was stored; that job is `failed`, not `partial`.
- `created`/`approved`/`produced`/`rejected`/`failed`/`regenerationAttempts`/`partial` and the three
  grouping maps are exactly the `summarizeReviewedJob` result; the report adds no count of its own. The
  number of replacement slots is `difficultyPlanJson` entries whose `slotIndex >= requested`.
- Regeneration of a **stored** question is a new job with `count: 1` whose result carries
  `regeneratesQuestionId`; it is a new `question` row with its own provenance, never an edit of the
  original ([QUESTION_GENERATION](../ai/QUESTION_GENERATION.md) §8, AI-3).

## 4. Attempt events (append-only)

`generation_attempt` is the durable, append-only event log; one row per attempt event, never updated or
deleted ([DATABASE_SCHEMA](./DATABASE_SCHEMA.md)).

| `kind` | Written when | Terminal for the attempt? |
|---|---|---|
| `generated` | the generator returned a candidate | no — the reviewer must decide |
| `reviewed` | the reviewer decision is recorded (`decision` `pass` or `reject`) | `pass` → finalisation; `reject` → refused |
| `technical_reject` | technical validation refused the candidate | yes, refused |
| `duplicate` | the final duplicate check refused the candidate | yes, refused |
| `failed` | generation/transport failed (`failureCategory`) | yes, refused |
| `stored` | question + version + validation committed | yes, terminal success |

Rules:

1. **Latest event per attempt decides the next action** (`deriveSlot`): `generated` → review;
   `reviewed` `pass` → finalise; any refusal → next attempt, or exhausted at attempt 4; `stored` → done.
2. **`stored` wins over everything.** A slot with a `stored` event can never be re-processed.
3. **One row per `(jobId, slotIndex, attemptNo, kind)`** — the unique key makes a crash-retry idempotent.
4. Each row records `agent`, `competencyId`, `difficulty`, `generatorPromptVersion`,
   `reviewerPromptVersion`, `modelId` and the scrubbed raw refs (`rawResponseRef`, `solverRawRef`,
   `auditorRawRef`, `reviewerRawRef`) needed to explain a decision.
5. **Nothing a candidate contains is stored before PASS**: `candidateJson` lives only on the attempt
   row, not in the bank; the `question` row is written with the `stored` event in one transaction.

## 5. Restart and crash recovery

A provider request **cannot be resumed mid-flight**, and the product never claims otherwise. On start the
backend runs this inspection before reporting ready
([DEPLOYMENT_AND_BACKUP.md](../architecture/DEPLOYMENT_AND_BACKUP.md) §1.2 step 4). Slot state is
**derived from events**, so a restart loses no cursor:

| Leftover state | Decision | Reason |
|---|---|---|
| `queued` job (no attempt sent) | resume normally | no provider request exists yet |
| slot with no event, or `generated` | continue: run the review, or generate attempt 1 | nothing to duplicate |
| call sent, no event recorded | record `failed` (`interrupted`), job `interrupted` | the provider may or may not have generated; retrying is a **new** request |
| `reviewed` `pass`, not yet finalised | finalise (validate → duplicate → store) | candidate and review are already durable |
| slot `stored` | terminal; keep the question | output already durable |
| `completed` / `failed` | untouched | terminal |

Rules:

1. **Resume only what is technically safe**; everything else becomes `interrupted` with an explicit
   retry action.
2. **Partial results are kept** (§3) — an interrupt never deletes stored questions.
3. **No duplicate questions.** A retried slot re-checks `contentHash` (V-08) and the pipeline's final
   duplicate check; a repeated `stored` event for the same slot is refused by the unique key.
4. **The user is told.** An `interrupted` job raises a `generation_interrupted` notification with the
   counts and the retry action.
5. **A retry is a new provider request.** The UI says "coba lagi", never "melanjutkan".
6. `POST /generation-jobs/:id/retry` recomputes each slot's next action with `deriveSlot` and continues
   only slots that are not `stored`; a stored slot is never regenerated.

## 6. Persistence shape

`generation_job` (job row, status, counters, `workflowVersion`, `difficultyPlanJson`, `createdAt`) and
`generation_attempt` (the event log above). The legacy tables `generation_batch` remain for legacy jobs
(§7). The shape is owned by [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md); the logical requirement here is
that **each slot is its own unit** — a question's row, its first version, its validation record and its
`stored` event commit together, and a refused attempt leaves no question row behind. One slot's failure
never rolls back another's.

Creation is capped (AUD-14): at most **five** jobs may be `queued` or `running` at once, and at most **forty**
starts are accepted in a rolling 24 hours counted from `createdAt`. Both refusals are `429 RATE_LIMITED` with
`reason: "active_job_limit" | "daily_job_limit"` and a `retryAfterMs`; they are counted from rows, so a restart
does not reset the allowance, and creation is serialized in the serving process so a double submit cannot slip
between the count and the insert.

## 7. Legacy jobs (`workflowVersion = 'legacy'`)

Jobs created before `reviewed_v1` keep their original batch runner and their batch-shaped report: the
backend still splits the request into batches sized by the model's `maxContextTokens`
([AI_PROVIDER_ARCHITECTURE](../ai/AI_PROVIDER_ARCHITECTURE.md) §6) and validates each question
technically on arrival. `generation_batch` rows stay readable; no `generation_attempt` row exists for a
legacy job, and it is never migrated to `reviewed_v1`. New jobs always record `reviewed_v1`.

## 8. Boundaries

- Pipeline stages and failure categories → [QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md).
- Reviewer layers and prompt shapes → [AI_VALIDATION.md](../ai/AI_VALIDATION.md),
  [PROMPT_SPECIFICATION.md](../ai/PROMPT_SPECIFICATION.md).
- Sampling procedure after the job finishes → **none; the sampling workflow is withdrawn**
  ([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §6).
- Notification records → [NOTIFICATION_SPECIFICATION.md](./NOTIFICATION_SPECIFICATION.md).
- No pause/resume/cancel semantics at all: MVP generation jobs have none of the three (§2).
