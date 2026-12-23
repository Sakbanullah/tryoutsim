# Question Generation

Canonical source for the **generation pipeline**: how a request becomes questions in the Bank Soal.
Referenced by [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §6 and
[PRD.md](../product/PRD.md) §9.5 (FR-G1…FR-G8).

The prompt text is canonical in [PROMPT_SPECIFICATION.md](./PROMPT_SPECIFICATION.md); the provider
interface in [AI_PROVIDER_ARCHITECTURE.md](./AI_PROVIDER_ARCHITECTURE.md); the validation rules in
[AI_VALIDATION.md](./AI_VALIDATION.md). This file owns the pipeline and its failure taxonomy; the
backend execution lives in [GENERATION_JOBS.md](../backend/GENERATION_JOBS.md).

**Decision history (unchanged, then narrowed).** The Product Owner withdrew the *user-facing* AI
draft → review → approval → sampling workflow on 2026-11-14 ([AUDIT.md](../AUDIT.md) AUD-95): there is
still no human approval step, no batch sampling quota and no draft question. On **2026-12-23** the
Product Owner reversed one part of that decision — an **automated quality gate** now runs before any
generated question is stored ([AUDIT.md](../AUDIT.md) AUD-110). The gate is internal: two generator
agents plus an independent reviewer, no user-facing review queue.

---

## 1. Pipeline (`reviewed_v1`)

AI is **one way to put a question in the bank**, not a separate management system (Product Owner
2026-11-14). A candidate is stored only after it passes the reviewer gate, the difficulty band check,
technical validation and the final duplicate check. **No candidate is stored before PASS.**

```mermaid
flowchart TD
  R[Request: competencyIds, count, difficulty or difficultyMix] --> PLAN[Plan slots 0..count-1<br/>agent A/B alternating]
  PLAN --> G[Attempt n: generator agent A or B]
  G --> GEN[generated event · candidate]
  GEN --> S[Reviewer solver call<br/>stem/options only]
  S --> A[Reviewer auditor call<br/>full candidate + solver result]
  A --> BAND{Main recomputes k1+k2+k3<br/>band == target?}
  BAND -->|no| REJ[reviewed reject]
  BAND -->|yes| TECH{Technical validation §3}
  TECH -->|fail| TREJ[technical_reject]
  TECH -->|pass| DUP{Final duplicate check}
  DUP -->|duplicate| DUPX[duplicate]
  DUP -->|unique| STORE[stored event + question insert + validation, one tx]
  REJ --> NEXT{n < 4?}
  TREJ --> NEXT
  DUPX --> NEXT
  NEXT -->|yes| G
  NEXT -->|no, original slot| REPL[One replacement slot, same agent/competency/difficulty]
  NEXT -->|no, replacement slot| FAILED[failed]
```

1. **Request** names `competencyIds` (leaves), `count`, and **exactly one** of `difficulty` (one label
   for every slot) or `difficultyMix` (`{easy?, medium?, hard?}` counts summing to `count`). The
   requested difficulty is a hard selection criterion now, not a hint: the reviewer band must equal it.
2. **Slots are planned deterministically** (`planSlots`): competency round-robin over `competencyIds`,
   agent alternating **A/B**, difficulty taken from the request or expanded from `difficultyMix` in
   `easy → medium → hard` order. A job therefore has exactly `count` original slots, each pinned to one
   agent, one competency and one difficulty label.
3. **Each slot runs one generator attempt at a time.** Agents A and B are the **same global model**
   with two separate generator contexts; there is no second provider and no fallback
   ([AI_PROVIDER_ARCHITECTURE.md](./AI_PROVIDER_ARCHITECTURE.md) §7).
4. **Every candidate is reviewed twice by an independent reviewer.** The reviewer is the same global
   model with two separate contexts: a **solver** call that sees only the item, the competency, the
   target difficulty and the rubric (never the key, the explanation or the generator's difficulty
   claim), then an **auditor** call that sees the full candidate plus the solver's result. Only then is
   a `PASS`/`REJECT` decision recorded ([AI_VALIDATION.md](./AI_VALIDATION.md) §1.1).
5. **The main process recomputes the difficulty band** from the reviewer's `k1`/`k2`/`k3` scores. The
   reviewer's own total and band are never trusted. `PASS` requires reviewer `PASS` **and**
   `band === target difficulty` **and** technical validation.
6. **The v4 contract separates the model's material from the rendered artifact.** The generator returns
   `optionRationale` (one rationale per `A..E`), never a free `explanation`; the server composes the
   single `explanation` from the key plus the rationale. A visual item returns a closed-vocabulary
   `visualSpec` (`shape_sequence`) and `needsVisual`; the server renders the SVG. Raw model SVG is
   refused. The deterministic V-15a/b/c, V-16 and V-17 gates then run before storage (§3).
7. **Only a fully accepted candidate is stored**, in one transaction with its first version, its
   validation record and its `stored` attempt event. A refusal writes no `question` row; it writes one
   refusal event and moves to the next attempt.
8. **The pipeline runs without the browser.** The user may navigate away or close it; the job continues
   on the backend and the outcome reaches the user through the notification centre
   ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §1,
   [NOTIFICATION_SPECIFICATION.md](../backend/NOTIFICATION_SPECIFICATION.md) §2).

Legacy jobs created before this workflow keep the old batch runner
([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §7). New jobs record
`workflowVersion = 'reviewed_v1'`.

## 2. Provenance on arrival

Each stored question pins: provider, model, prompt template + version (generator v4 and reviewer v1
separately), generation id, **slot index**, **attempt number**, **generating agent**, and timestamp.
A v3 job that was in flight when v4 shipped keeps `question.twk_2026@3` and its v3 contract.
This is the `provenance` block of
[QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §2, stored for traceability only —
it is never shown in the UI and never filters the bank. The provider/model values are **reported
metadata** from the configured call, not proof of the model that answered. The official-claim
prohibition (§2.1, V-12) runs on every question.

The append-only `generation_attempt` log is the durable record of how the candidate was produced and
reviewed: one row per event, never updated
([DATABASE_SCHEMA.md](../backend/DATABASE_SCHEMA.md) `generation_attempt`).

## 3. Validation on arrival

A candidate reaches storage only after this ordered gate; each layer is owned elsewhere and is not
restated here:

| Layer | Owner | Effect on failure |
|---|---|---|
| Review (solver + auditor) | [AI_VALIDATION.md](./AI_VALIDATION.md) §1.1 | `reviewed` event with `decision = 'reject'`; regeneration |
| Difficulty band recomputation | [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §1.1 / §1.1.1 | treated as a review reject (band ≠ target) |
| Technical validation run | [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5, AI-side view [AI_VALIDATION.md](./AI_VALIDATION.md) §3 | `technical_reject` event; regeneration. Includes V-15a/b/c explanation self-consistency (v4), V-16 visual presence and V-17 visual-spec/render agreement |
| Final duplicate check | [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §7.1 (V-08) | `duplicate` event; regeneration |

- A question that passes is **stored `active` and eligible at once** (FR-G3, US-B6).
- Each slot is validated and written on its own: its row, its first version, its validation record and
  its `stored` event commit together. A failed attempt leaves no row behind.
- **No sampling gate and no human approval exist.** The gate is automated; nothing waits for a user
  decision ([AUDIT.md](../AUDIT.md) AUD-95, AUD-110).

## 4. Job report counts

Canonical definitions ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §3 uses the same words):

| Count | Meaning |
|---|---|
| `requested` | original slots planned (`count`) |
| `created` | candidates the generator returned (`generated` events) |
| `approved` | slots whose independent review recorded a PASS after the recomputed band matched |
| `produced` | slots with a terminal `stored` event — questions actually in the bank |
| `rejected` | attempt outcomes refused by review, technical validation or the duplicate check (counted once per attempt) |
| `failed` | attempt outcomes where generation or transport failed |
| `regenerationAttempts` | `generated` events beyond attempt 1 (`attemptNo > 1`); a replacement slot's first attempt is not a regeneration |
| `partial` | at least one question stored but fewer than `requested` |

`created`, `approved`, `produced`, `rejected`, `failed` and `regenerationAttempts` are per attempt log,
so `created ≥ produced` and `approved ≥ produced`. A reviewer-approved slot that then fails the
technical or duplicate check counts in both `approved` and `rejected`.

## 5. Attempts, regeneration and replacement

- **At most 4 attempts per slot** (`MAX_ATTEMPTS = 4`): attempt 1 is the initial generation, attempts
  2–4 are regenerations on the same agent, competency and difficulty.
- A regeneration is a **fresh full generation**, not an edit or a paraphrase: the prompt carries the
  reviewer's `issues` and `instructions` plus the rejected candidate as context (generator v4's
  regeneration context; a v3 job in flight keeps v3). The deterministic V-15/V-16/V-17 refusal records
  its failed checks, which the next attempt receives as feedback lines naming exactly what was
  inconsistent.
- **At most one replacement per failed original slot** (`MAX_REPLACEMENTS = 1`). When an original slot
  exhausts attempt 4, the job plans one replacement slot at `slotIndex >= count` with the **same agent,
  competency and difficulty** and `replacesSlotIndex` pointing at the original. A replacement slot gets
  its own 4 attempts and is never replaced again.
- Therefore a job has **at most `2 × count` slots**. A stored slot is terminal: no further event can
  change it and no second PASS is possible for that slot.
- Each event is 1-based in `attemptNo` and carries one `kind`: `generated`, `reviewed`,
  `technical_reject`, `duplicate`, `failed`, `stored`.

## 6. Failure taxonomy (canonical ids)

| Category | Meaning | Retry? |
|---|---|---|
| `timeout` | provider exceeded `timeoutMs` | yes |
| `auth` | 401/403 — key rejected | no (until key fixed) |
| `rate_limit` | 429 | yes, honouring retry cap |
| `malformed_json` | non-JSON or wrong schema despite contract | yes (regenerate) |
| `schema_violation` | JSON parsed but not a usable question list | yes (regenerate) |
| `provider_error` | any other provider/transport failure | yes |
| `interrupted` | the app stopped while the call was in flight | yes (explicit retry, §7) |

A generation or transport failure is recorded as a `failed` event with the category in
`failureCategory`; it consumes one attempt. Review, technical and duplicate refusals are distinct event
kinds, not failure categories. The raw response is always viewable (FR-G6), scrubbed. `malformed_json`
and `schema_violation` are distinct: one is "not JSON", the other is "JSON of the wrong shape"
([AI_VALIDATION.md](./AI_VALIDATION.md)).

**Retry is always on the same provider and model.** There is no automatic fallback
([AI_PROVIDER_ARCHITECTURE.md](./AI_PROVIDER_ARCHITECTURE.md) §7).

## 7. Interruption and restart

A provider request cannot be resumed mid-flight, and the product never claims otherwise.

The current slot state is **derived from its events** (`deriveSlot`), never from a mutable cursor. On
restart the backend inspects leftover jobs ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §5):

| Situation | Action |
|---|---|
| Slot had no event yet, or only `generated` | Safe to continue: the review runs, or attempt 1 starts normally |
| Slot has a `generated` event whose review never returned | Resume the review of the **stored candidate**; no second generation call |
| Attempt was sent, no event recorded | Attempt recorded as `failed`/`interrupted`; **no retry is attempted automatically**; the user is offered "coba lagi" |
| Slot has a `stored` event | Terminal; kept — no duplicate is created on retry |

Duplicate protection is the `contentHash` check on insertion (V-08), run under a transaction-scoped
advisory lock shared by every insert path
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §7.1), plus the pipeline's own
final cross-agent duplicate check before insert, so two agents (or a retried slot) can never double-insert
a question.

## 8. Regeneration and repair

Two different things share the word "regeneration":

- **In-job regeneration** — a new attempt for a slot that was refused, on the same agent, competency and
  difficulty, capped at 4 attempts (§5). It is internal to the job.
- **Regenerating a stored question** — a **new job** with `count: 1` and the original's parameters; the
  result is a new question row carrying `regeneratesQuestionId` in its provenance pointing at the
  original. The original is kept (or archived by the user), so no provenance record is overwritten and
  the two are never conflated as one question ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §3).

A repaired question (edited after a failed validation or a report) is **not** a regeneration: it keeps
its id and gets a new `contentVersion`; a passing edit returns it to `active`
([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §6.4).
