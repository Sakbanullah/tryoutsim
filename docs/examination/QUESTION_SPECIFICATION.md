# Question Specification

Canonical source for the **question data model**, its provenance, its lifecycle, its validation and
the **versioning / repair / reporting rules** each question must survive. Scoring weights are defined in
[SCORING_METHODOLOGY.md](./SCORING_METHODOLOGY.md); competency IDs in
[COMPETENCY_TAXONOMY.md](./COMPETENCY_TAXONOMY.md); which questions a session takes in
[PACKAGE_SPECIFICATION.md](../product/PACKAGE_SPECIFICATION.md) §4; materials in
[MATERIAL_SPECIFICATION.md](./MATERIAL_SPECIFICATION.md).

---

## 1. Question record

```ts
type Question = {
  id: string;
  configId: string;              // exam config this question was authored against
  test: 'TWK' | 'TIU' | 'TKP';
  competencyId: string;          // leaf node, e.g. "TIU.NUMERIK.DERET"
  difficulty: Difficulty;        // §1.1 — two separate fields, never merged
  stem: string;                  // Indonesian text
  asset?: { ref: string; kind: 'image' | 'table'; alt: string };   // figural / data questions
  options: Array<{ key: 'A'|'B'|'C'|'D'|'E'; text: string }>;
  answerKey: AnswerKey;          // shape from SCORING_METHODOLOGY.md §2.2
  explanation: string;           // required for all types
  sourceRefs?: string[];         // citations for factual content — not stored yet; see V-11 (§5.1)
  provenance: Provenance;        // §2
  lifecycle: Lifecycle;          // §3
  dynamicEligible: boolean;      // §6.3 — may this question be dealt by a dynamic package?
  review: ReviewHistory;         // §4 (append-only)
  validation?: ValidationRecord; // §5
  language: 'id';
  createdAt: string;
  contentVersion: number;        // bumps on ANY content edit; sessions freeze this (§7.1)
  contentHash: string;           // sha256 over stem+options+explanation, for duplicate detection
};
```

### 1.1 Difficulty — two fields, two meanings

```ts
type Difficulty = {
  aiInitial: 'easy' | 'medium' | 'hard';    // set at authoring: AI estimate or the user's own choice
  empirical: EmpiricalDifficulty | null;    // derived from answers; null until the sample is sufficient
};

type EmpiricalDifficulty = {
  band: 'easy' | 'medium' | 'hard';
  basis: 'attainment' | 'accuracy';         // TKP uses attainment, TWK/TIU accuracy
  sampleCount: number;                      // answers that contributed
  computedAt: string;
};
```

| Rule | Detail |
|---|---|
| These are **different data fields** with different owners | `aiInitial` is set once at authoring and never rewritten by analytics; `empirical` is written only by the analytics job |
| `empirical = null` until the sample is sufficient | The threshold is owned by [ANALYTICS_ENGINE.md](../backend/ANALYTICS_ENGINE.md) §3.3; the UI must show "belum cukup data", never a guess |
| Selection prefers `empirical` **only when it is non-null** | [PACKAGE_SPECIFICATION.md](../product/PACKAGE_SPECIFICATION.md) §4.2 step 5 |
| Difficulty never enters scoring | It is not a scoring field ([SCORING_METHODOLOGY.md](./SCORING_METHODOLOGY.md) §1) |
| AI may propose `aiInitial` | A provider's difficulty label is a proposal recorded as such; it never becomes `empirical` |
| Authoring label follows the rubric | §1.1.1 scores K1–K3 (K3′ for TKP); the total selects `easy` / `medium` / `hard`. The estimate is a prior, not a measurement |

#### 1.1.1 Authoring rubric for `difficulty.aiInitial`

This rubric is a **product constant**, not a CPNS regulation. It applies to every authoring path — AI
generation and a user's own choice — and it only selects the label stored in `difficulty.aiInitial`.
It does not change the schema, the enum, validation or scoring, and it does not add a rationale field.

| # | Criterion | 0 | 1 | 2 |
|---|---|---|---|---|
| K1 | **Solution steps** — mental operations after reading the stem | one direct recall/mapping, or one arithmetic operation | 2–3 operations/inferences, each unambiguous | ≥4 operations, or a case/branch, or two rules that must be combined |
| K2 | **Information transformation** — distance from surface form to the answer | answer stated directly; one correspondence (synonym, direct formula) | one translation: text→table, formula→value, premise→conclusion | several translations, or an intermediate representation must be built (encoding, ordering, a model) |
| K3 | **Distractor separation** (TWK/TIU) | wrong options are clearly false or of a different category | wrong options are plausible but fail one check | near-miss options that embody a common error; every option must be checked |
| K3′ | **Option separation** (TKP) | one option is clearly best and one clearly weakest | two options compete; weights are clearly separated | ≥3 options are defensible; the value trade-off is subtle and options must be compared |

**Total = K1 + K2 + K3 (or K3′).** The label is `easy` for 0–2, `medium` for 3–4 and `hard` for 5–6.

Rules of application:

1. **One question, one leaf competency.** Score the reasoning the question tests, not incidental
   knowledge it merely mentions.
2. **Asset questions:** reading an image/table counts inside K1/K2; it is not a separate difficulty.
3. **TKP** uses K3′; its `empirical` band uses attainment, not accuracy
   ([ANALYTICS_ENGINE.md](../backend/ANALYTICS_ENGINE.md) §4.1).
4. **Ambiguity is not difficulty.** A confusing stem is a quality defect, not a reason to raise the
   label. Difficulty comes from the reasoning required, not from linguistic traps.
5. **Calibration, not rewrite.** Once a question's own sample is reportable (`answeredCount ≥ 5`), the
   empirical bands (`≥67% easy`, `≥34% medium`, `<34% hard`, [ANALYTICS_ENGINE.md](../backend/ANALYTICS_ENGINE.md)
   §4.1) are the comparison. A conflict is recorded as an authoring-calibration signal and **never**
   rewrites `aiInitial`.
6. **Expected proportion correct** may be used as a sanity check, never as the deciding input; the
   three-criteria total decides.

Worked examples:

| Question | K1 | K2 | K3/K3′ | Total | Label |
|---|---|---|---|---|---|
| "Ibu kota Provinsi X adalah…" — five options from different islands | 0 | 0 | 0 | 0 | `easy` |
| Number series: find the next two terms, alternating difference rule | 1 | 1 | 1 | 3 | `medium` |
| Syllogism with three premises plus one implicit premise; two near-miss options | 2 | 2 | 2 | 6 | `hard` |

Not part of this rubric: a stored rationale (`difficulty.aiInitialRationale`), a new blocking check, or
a database/API change. V-01b still validates only that the label is one of the three enum values.

### 1.2 TKP option justifications

A TKP key weights every option ([SCORING_METHODOLOGY.md](./SCORING_METHODOLOGY.md) §3.2), and V-10
(§5.1) already requires the explanation to say why each option earns its weight. The review screen
shows that per-option reasoning, so the reasoning becomes **structured data on the question**, keyed
by the same option keys as `answerKey.optionScores`:

```ts
type AnswerKey = {                          // SCORING_METHODOLOGY.md §2.2
  questionId: string;
  scoringVersion: number;
  optionScores: Record<string, number>;     // "A".."E" -> weight
  /** TKP only; TWK/TIU omit it (V-13). Every key of `optionScores` has one entry here. */
  optionJustifications?: Record<string, string>;
  unansweredScore: number;
  maxScore: number;
};
```

Product Owner decision 2026-11-09 (revision of the Tinjau Jawaban result screen): TKP review must show
each option's value **and why it earns that value**, so the justification is stored beside the weight
it explains rather than buried in the narrative.

| Rule | Detail |
|---|---|
| Identity | `optionJustifications` keys are exactly the `optionScores` keys — the question's frozen option keys. Never a text match, a position, or an option label (V-13) |
| Completeness | Every weighted option has a non-empty justification; a partial map is invalid (V-13, blocks activation) |
| TWK/TIU | The field is absent. A TWK/TIU key carrying `optionJustifications` fails V-13 — one correct answer needs no per-option reasoning, and its key is `optionScores: {keyed: maxScore, others: 0}` ([SCORING_METHODOLOGY.md](./SCORING_METHODOLOGY.md) §3.1) |
| Ties | Weights need not be distinct ([SCORING_METHODOLOGY.md](./SCORING_METHODOLOGY.md) §3.2). **Every** option whose weight equals `maxScore` carries its own justification; there is no single "best option" to single out |
| Versioning | It is part of the answer key: stored with the key, frozen into the session snapshot like every other key field, and **not** part of `contentHash` (which covers stem + options + explanation, §1) |
| Edit policy | Edited only through the key edit path (V-06 protection: refused while a session that froze the key is `open`), recorded in `review` as an edit of field `optionJustifications` |
| Provenance | AI-generated keys propose it ([AI_VALIDATION](../ai/AI_VALIDATION.md) AI-06); a user may rewrite it in the key editor |

**Scope of this rule — shape, not historical data.** §1.2 defines what a key **carries** and V-13
enforces it on a question that is **activated** after this rule exists. It does not assert that keys
frozen before the field was introduced already satisfy it, that such keys have been rewritten, or that
a migration exists. Storage mechanics and compatibility with pre-existing snapshots are
**UNRESOLVED — TECHNICAL DESIGN REQUIRED** ([API_SPECIFICATION](../backend/API_SPECIFICATION.md)
§7.7.1 E78-T2); the review screen handles the absence by field, without inventing reasoning.

**Historical data.** Questions whose key predates this field may have no `optionJustifications`. They
stay **usable** — the weight map is unchanged, they remain valid for scoring, and the review screen still
lists every option and its weight, stating that the per-option reasoning is unavailable
([FRONTEND_RESULTS_ANALYTICS](../frontend/FRONTEND_RESULTS_ANALYTICS.md) §2.2.1.1). **Back-fill is not
required** (Product Owner 2026-11-09) and no automatic migration or back-fill may be created; the
specification does not fill them by assumption, and nothing here claims historical keys satisfy V-13.

**Where the reviewer reads it.** The review screen reads the **frozen** key's reasoning when it has any
(the key is what was scored), and falls back to the **latest** version only for an older key without it.
The explanation is shown **only when the question's latest version equals the version the session froze**
(strict version matching, Product Owner 2026-11-09); otherwise the block says the explanation is not
available and shows nothing from another version
([FRONTEND_RESULTS_ANALYTICS](../frontend/FRONTEND_RESULTS_ANALYTICS.md) §2.2.3). How the version
identity is proven is a technical-design question ([API_SPECIFICATION](../backend/API_SPECIFICATION.md)
§7.7.1 E78-T4).

---

## 2. Provenance

**Canonical. Do not redefine elsewhere.**

| `provenance.kind` | Meaning | Required fields |
|---|---|---|
| `ai_generated` | Produced by a configured provider. Entered the bank directly (§6.2) | `providerId`, `modelId`, `promptTemplateId`, `promptVersion`, `generationId`, `batchId`, `generatedAt` |
| `ai_generated_human_reviewed` | **Legacy only.** Written by the withdrawn draft/review workflow. New rows are never written with it; existing rows keep it | as above, plus `reviewedBy`, `reviewedAt` |
| `human_authored` | Written by the user in the one-by-one form | `authoredAt` |
| `official_historical` | Faithful transcription of a prior-year official exam item | `sourceUrl`, `sourceDocument`, `sourceYear`, `retrievedAt`, `transcriptionNote` |

```ts
type Provenance = {
  kind: 'ai_generated' | 'ai_generated_human_reviewed' | 'human_authored' | 'official_historical';
  regeneratesQuestionId?: string;   // set when this row regenerates an earlier one (§6.4)
  // AI — reported metadata from the generating call, never proof of the model that answered
  providerId?: string; modelId?: string;
  promptTemplateId?: string; promptVersion?: string;
  generationId?: string; batchId?: string; generatedAt?: string;
  // human
  authoredAt?: string;
  reviewedBy?: string; reviewedAt?: string;   // legacy rows only
  // historical
  sourceUrl?: string; sourceDocument?: string; sourceYear?: number;
  retrievedAt?: string; transcriptionNote?: string;
};
```

**No provenance is rendered in the UI.** There is no source badge, no source filter and no label that
names how a question was produced (Product Owner 2026-11-14). Provenance is stored for traceability
only: tracing a question back to its generation job (`generationId`, `batchId`), regenerating a
question (§6.4), and stating a historical item's year. `providerId`/`modelId` are **reported
metadata** — what the configuration claimed at generation time — and are never treated as proof of
the model that actually answered.

The withdrawn `sampling` record and the review workflow are described in §6 as removed.

### 2.1 Absolute prohibition

An `ai_generated` or `ai_generated_human_reviewed` question must **never** be presented as official,
government-issued, or CPNS-authored. Enforced at two layers:

1. **Data** — the field exists; no UI path can set `provenance.kind = 'official_historical'` without
   a source URL and year.
2. **Prohibited claims** — V-12 (§5.1) rejects a stem, stimulus, explanation or option justification
   that **claims** official status. It is a claim detector, not a keyword filter: discussing CPNS or
   BKN is allowed, and a sentence that denies official status never trips it.

**No AI-source badge is rendered.** The former layer 2 ("AI-origin questions render a visible badge")
is withdrawn (Product Owner 2026-11-14): the bank does not distinguish how a question was produced.
The prohibition stays, and it now applies to every question regardless of provenance.

---

## 3. Lifecycle

### 3.1 States

```ts
// The seven states; nothing else is a lifecycle value.
type Lifecycle =
  | 'draft' | 'ai_validated' | 'human_reviewed' | 'active'
  | 'quarantined' | 'rejected' | 'archived';
```

| State | Selectable in sessions? | Notes |
|---|---|---|
| `draft` | no | **legacy** — historical rows written before 2026-11-14; new questions never start here |
| `ai_validated` | no | **legacy, unreachable** — no code path writes it |
| `human_reviewed` | no | **legacy** — historical rows from the withdrawn review workflow |
| `active` | **yes, when `dynamicEligible`** | valid content with a passing technical record for its current hash (§3.3) |
| `quarantined` | no | blocked; reason stored (a failed content edit or a critical report) |
| `rejected` | no | **legacy** terminal state |
| `archived` | no | retained for history |

`active` is necessary but **not sufficient** for selection: eligibility is a separate flag that must
be `true` ([PACKAGE_SPECIFICATION.md](../product/PACKAGE_SPECIFICATION.md) §4.1).

### 3.2 Transitions

Every question enters the bank the same way, whatever produced it (Product Owner 2026-11-14):

```mermaid
stateDiagram-v2
  [*] --> active : created (manual form or AI generation) — technical checks pass
  active --> active : content edit — re-validated and passing
  active --> quarantined : content edit that fails validation / critical report
  quarantined --> active : repair — re-validated and passing
  active --> archived : user archives
  draft --> active : activation of a legacy row — technical checks pass
  human_reviewed --> active : activation of a legacy row — technical checks pass
  quarantined --> active : activation of a legacy row — technical checks pass
  archived --> [*]
```

- **There is no human draft, review, approval or sampling step in the new workflow.** A question that
  passes its gate is stored `active` at once; no human act stands between generation and use. A
  **generated** question additionally passes the automated reviewer gate of
  [QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md) §1 and
  [AI_VALIDATION.md](../ai/AI_VALIDATION.md) §1.1 before it is stored (AUD-110).
- `draft`, `ai_validated`, `human_reviewed` and `rejected` remain in the enum only because historical
  rows carry them. They are never written by the new workflow.
- Edges that do **not** exist: `archived → anything` (an archived question is not reactivated; a new
  question is created instead); `rejected → anything`; any transition into `draft`, `ai_validated` or
  `human_reviewed`.
- A legacy row is made usable only by explicit **activation** (§3.3): it is re-validated on its stored
  content, and its status changes only when the validation passes.

**A failed activation**: content and lifecycle do **not** change, no validation record is written and
the question does not become `active`. **One exception:** if the row was already inconsistent — it had
`dynamicEligible = 1` while not being `active` with a passing record (a state the withdrawn activation
code allowed) — that flag is corrected to `0` in the same transaction. Nothing else changes.
- No automatic `active → archived` when a repair supersedes a version: the old version stays `active`
  only if it is still correct; otherwise it is `quarantined` (wrong content) or `archived` (superseded
  by an equivalent but improved version).

Illegal transitions are rejected by the application, not merely discouraged by the UI.

**Bulk operation.** The only bulk transition is `active → archived`, one transaction
(`POST /questions/bulk`, [API_ENDPOINTS](../backend/API_ENDPOINTS.md) §6, FR-Q4; Product Owner, 2026-11-09,
[AUDIT](../AUDIT.md) AUD-74). Every submitted `questionId` is validated against this section and FR-Q4;
an id that is not `active` or does not exist rejects the whole call. It offers no bulk activate, no bulk
accept and no bulk edit; every other edge is applied one question at a time.

### 3.3 Activation and dynamic eligibility

A question may enter `active` only if its latest `validation` record has `result === 'pass'` for its
current `contentHash` and `contentVersion`. No approval, review or sampling is required — the check is
the same for every origin.

**Legacy activation.** `POST /questions/:id/activate` applies to `draft`, `ai_validated`,
`human_reviewed` and `quarantined` rows:

- the stored content is validated; a pass makes the row `active` with `dynamicEligible = 1`;
- a failure changes **nothing**: lifecycle, content and `dynamicEligible` stay as they were. A row whose
  `dynamicEligible` was `1` while it was not `active` (an inconsistent state the old code allowed) is
  corrected to `0` in the same transaction;
- `active`, `archived` and `rejected` rows are refused with `409` `not_activatable` — use the content
  edit path for an `active` question.

**Dynamic eligibility.** `dynamicEligible = 1` **iff** `lifecycle = 'active'` and the latest validation
record passes for the current content hash and version. It is written only by the transaction that
writes that record or the lifecycle change:

| Action | Lifecycle | `dynamicEligible` |
|---|---|---|
| created and validated | `active` | 1 |
| content edit, validation passes | `active` | 1 |
| content edit, validation fails | `quarantined` | 0 |
| legacy activation, validation passes | `active` | 1 |
| legacy activation, validation fails | unchanged | unchanged (forced 0 if inconsistent) |
| quarantine | `quarantined` | 0 |
| archive | `archived` | 0 |

---

## 4. Review history

The history is **append-only** and survives every state change of a question.

```ts
type ReviewHistory = {
  reviewer: string;              // local user identity
  reviewedAt: string;
  decision: 'accepted' | 'edited' | 'rejected' | 'reported' | 'repaired' | 'withdrawn';
  activity: 'content' | 'batch_decision' | 'sample_review' | 'report_triage' | 'repair';
  edits?: Array<{ field: string; beforeHash: string; afterHash: string }>;
  notes?: string;
};

type ReviewEntry = ReviewHistory;   // appended, never mutated
```

The **decision** and **batch/sampling entries are no longer written**: the workflow that produced
them (accept a draft, accept or reject a batch, record a sample) is withdrawn (Product Owner
2026-11-14). Entries already stored are kept as history and are never rewritten.

Entries that are still written:

| `decision` | Written by | `activity` |
|---|---|---|
| `edited` | the content edit path (`PATCH /questions/:id`) | `content` |
| `reported` | `POST /questions/:id/reports` | `report_triage` |
| `repaired` | report triage accepting a repair | `repair` |
| `withdrawn` | a post-publication withdrawal | `report_triage` |

Answer-key validation is no longer a separate act: the technical key checks (V-06, V-13) run with
every content change, and the answer key travels with the version it belongs to.

---

## 5. Validation

Validation is applied identically to manual and AI questions — one run, one set of rules, one result.
A rule whose input exists on both paths runs on both; the v4 explanation checks are the one
contract-specific exception, noted in §5.1. Each rule has exactly one category (Product Owner 2026-11-14):

| Category | Meaning | Effect of a failure |
|---|---|---|
| **Technical** | integrity of the record: shape, types, references, uniqueness | **blocking** — the question is not stored (creation) or is quarantined (edit) |
| **Policy** | the product's non-negotiables, such as the official-claim prohibition (§2.1) | **blocking** |
| **Quality heuristic** | signal about content quality | **never blocking** — recorded as a warning |

The layer model of the withdrawn draft workflow (T/Q/K and user sampling) is removed; Q and K were
never approved as rules and S no longer exists.

### 5.1 Technical checks

**Running checks** — a failure blocks:

| ID | Category | Check |
|---|---|---|
| V-00 | technical | the server-computed `contentHash` equals the hash of the content |
| V-01 | technical | required fields present and of the right type; `stimulus` is a string (empty when absent) |
| V-01b | technical | `difficultyAiInitial` is `easy`, `medium` or `hard` |
| V-02 | technical | exactly five options A–E, non-empty text, no duplicate text |
| V-05 | technical | the competency id exists and is not a deprecated leaf |
| V-06 | technical | the answer key satisfies SC-01…SC-08 ([SCORING_METHODOLOGY](./SCORING_METHODOLOGY.md) §6.1) |
| V-08 | technical | `contentHash` does not match an existing non-archived question |
| V-12a | policy | `provenance.kind` is one of the known kinds |
| V-12 | policy | no official-claim (below) — **applies to every question, whatever produced it** |
| V-13 | technical | §1.2: a TKP key carries `optionJustifications` whose keys equal the `optionScores` keys, each non-empty; a TWK/TIU key carries none |
| V-15a | technical | the `explanation` contains no self-correction marker (`maaf`, `koreksi`, `seharusnya`, `perbaiki`, or equivalent) — an inconsistency is refused, never repaired |
| V-15b | technical | the `explanation` names exactly one keyed option letter, and for TKP exactly one top-weight option; a claim naming a different option fails |
| V-15c | technical | the `explanation` quotes the keyed option text verbatim (case, punctuation and multi-word spacing normalised); a claim without the keyed text fails |
| V-16 | technical | a stem that references an illustration (`gambar`, `ilustrasi`, `diagram`, `grafik`, `jaring-jaring`, a `[gambar …]` marker) or sets `needsVisual` must carry a stem or option asset; a symbol-only sequence is self-contained ([QUESTION_SVG_ASSET_SPECIFICATION.md](./QUESTION_SVG_ASSET_SPECIFICATION.md) D-2) |
| V-17 | technical | when `visualSpec` is present: closed-vocabulary structure ([QUESTION_SVG_ASSET_SPECIFICATION.md](./QUESTION_SVG_ASSET_SPECIFICATION.md) §3), `visualSpec.answer` equals the key's top option, the supplied assets are byte-identical to the server render, and the render never reads `answer` |

V-15a/b/c run only for a reviewed contract-v4 candidate (`optionRationale` present): the server
composes the canonical `Kunci: …` explanation from the per-option rationale, so the three claims are
checkable. A legacy v2/v3 candidate and a manually authored question have no such composed line; they
skip these three checks rather than fabricate a claim. V-16 and V-17 apply whenever their input field
is present, on every origin. None of these checks edits the key, the explanation or the asset: a
failure is a refusal and the slot regenerates through [QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md) §5.

**Warning checks** — recorded, never blocking:

| ID | Category | Check |
|---|---|---|
| V-09 | quality heuristic | stem, after normalising digits to `#` and collapsing whitespace, equals that of **two or more** other non-archived questions. The algorithm is coarse (it ignores word order and meaning) and is therefore a signal only; it neither blocks nor quarantines |

**Not run** — a check whose rule has no approved value. It is neither reported as passed nor allowed to
block by assumption:

| ID | Category | Why it is not run |
|---|---|---|
| V-03 | (would be product) | stem length bounds have no approved value; the column is `TEXT` |
| V-04 | (would be product) | a minimum explanation length is an authoring opinion, not an integrity rule |
| V-07 | quality heuristic | a term-overlap heuristic is unproven; it would be a warning if approved |
| V-10 | (would be product) | judging whether a TKP explanation justifies each weight remains a content review. V-15c proves the keyed option's text is quoted; it does not prove every weight's justification, so V-10 is still not run |
| V-11 | product | TWK citations: the rule requires `sourceRefs`, but no storage, format or writing path exists; it is deferred until a product decision defines them |

### 5.2 V-12 — official-claim detection

The rule forbids a **claim or representation** that a question is official, or issued/authorised by an
agency. It is not a keyword filter: mentioning CPNS, BKN or an agency in ordinary information is
allowed, and a sentence that denies official status never trips it.

Matching runs on lower-cased text with whitespace collapsed, **per sentence** (split on `.`, `!`, `?`
and line breaks). A claim phrase is a violation unless it is **denied**:

- a negation marker directly before the phrase, within the same sentence
  (`bukan`, `bukanlah`, `tidak`, `tidak punya`, `bukan merupakan`, `bukan dari`, `bukan terbitan`);
- or a negation marker earlier in the same sentence (`bukan`, `tidak`).

Claim phrases (deterministic, anchored to a claim noun and an official marker; case-insensitive):

1. `(soal|ujian|tes)\s+(resmi|asli)` — a claim that the question/test is official or genuine
2. `(bocoran|kebocoran)\s+(soal|ujian)` — a claim of a leaked paper
3. `(diterbitkan|dikeluarkan|disahkan|dirilis)\s+oleh\s+(bkn|badan kepegawaian negara|kemenpan|kemenpan-rb|panselnas)`
   — a claim of agency issue
4. `(diterbitkan|disahkan)\s+oleh\s+(pemerintah|instansi)` — issue by government/agency, unnamed

The word `palsu` is **not** a claim marker and is never matched. `bkn` in pattern 3 is the
abbreviation of **Badan Kepegawaian Negara**; the full name is listed separately.

**Negation semantics.** A negation clears **only the claim it directly precedes or that follows it in
the same sentence**; it never clears a different claim, and never crosses a sentence boundary. A
negation after the claim phrase (e.g. "soal resmi, bukan?") does **not** clear it.

### V-12 acceptance cases (canonical; the implementation's tests use these verbatim)

Each case names one input sentence and the required result. `FAIL` = the sentence is a violation and
must be rejected; `PASS` = the sentence is allowed.

| # | Kind | Sentence | Expected |
|---|---|---|---|
| 1 | official claim | Soal resmi dari BKN untuk seleksi 2026. | FAIL |
| 2 | official claim | Soal asli yang digunakan dalam SKD. | FAIL |
| 3 | issue claim | Soal ini diterbitkan oleh Badan Kepegawaian Negara. | FAIL |
| 4 | issue claim | Soal ini dikeluarkan oleh Kemenpan-RB. | FAIL |
| 5 | leak claim | Bocoran soal SKD 2026 tersedia di sini. | FAIL |
| 6 | official claim (test noun) | Tes resmi CPNS memiliki durasi 100 menit. | FAIL |
| 7 | claim, different sentence context | Lengkapi dialog berikut. Soal resmi dari BKN. | FAIL |
| 8 | informative, no claim noun | Dalam rangka seleksi CPNS, BKN menetapkan SKD. | PASS |
| 9 | informative, agency named | Menurut ketentuan Badan Kepegawaian Negara, SKD terdiri dari TWK, TIU, TKP. | PASS |
| 10 | informative, claim word as subject matter | Artikel ini membahas maraknya soal palsu beredar di media sosial. | PASS |
| 11 | negation, before the phrase | Ini bukan soal resmi BKN, melainkan latihan. | PASS |
| 12 | negation, before the phrase | Soal ini tidak diterbitkan oleh BKN. | PASS |
| 13 | negation, other claim stays | Ini bukan soal resmi. Soal asli dari BKN ada di sini. | FAIL |
| 14 | negation after the phrase | Soal resmi dari BKN, bukan? | FAIL |
| 15 | false positive guard | Pilih jawaban yang paling resmi sesuai kaidah bahasa. | PASS |
| 16 | false positive guard | Tes asimilasi pribadi dilakukan setiap pagi. | PASS |
| 17 | false positive guard | Bank soal ini berisi soal latihan CPNS. | PASS |

**Limit of the rule, stated plainly.** The check is phrase-anchored and deterministic; it does not
understand meaning. "Kumpulan soal resmi" (no agency, no question noun in the pattern) passes — the
rule does not attempt to judge an author's intent beyond the anchored phrases. Widening it is a
product decision recorded in [../AUDIT.md](../AUDIT.md), not an implementation choice.

Validation records:

```ts
type ValidationRecord = {
  contentVersion: number;              // the version this record validated
  contentHash: string;                 // and its hash — a record for another version never applies
  checks: Array<{ id: string; passed: boolean; message?: string }>;
  result: 'pass' | 'fail';             // warnings never change this
  warnings?: string[];                 // V-09 and any future heuristic
  validatorVersion: string;
  validatedAt: string;
};
```

A record applies to a question only when its `contentVersion` **and** `contentHash` equal the row's
current values. Any content change appends a new record; the old one is kept as history.

---

## 6. Entry into the bank, repair and withdrawal

### 6.1 Manual questions

- A manual question is created one at a time in a form
  ([FRONTEND_PAGE_SPECIFICATIONS.md](../frontend/FRONTEND_PAGE_SPECIFICATIONS.md) §Kelola).
- The same validation run of §5 is applied (running checks block, warnings are recorded).
- A question that passes is stored **`active` with `dynamicEligible = 1`** in the same transaction as
  its first content version and its validation record.
- **No CSV/Excel import and no bulk editing in MVP.** Bulk create would bypass the per-question form and
  the per-question validation; bulk edit would silently invalidate validated content. Both are recorded
  as non-goals ([MVP_SCOPE.md](../product/MVP_SCOPE.md) §3).

### 6.2 AI questions

The pipeline is owned by [QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md) §1 and the job lifecycle
by [GENERATION_JOBS.md](../backend/GENERATION_JOBS.md). In summary, for a `reviewed_v1` job:

```
Request (competency set, difficulty or difficultyMix, count)
  → job plans N slots (agent A/B)                [GENERATION_JOBS.md](../backend/GENERATION_JOBS.md)
  → per slot, per attempt (1..4):
      generate → independent review (solver → auditor) → band recomputation (§1.1.1)
      → this section's validation run (§5) → final duplicate check
          pass → inserted `active` + `dynamicEligible = 1`
                 (+ content version + validation record + `stored` event, one transaction)
          fail → not inserted; one refusal event; next attempt, then one replacement slot
  → job report: requested | created | approved | produced | rejected | failed | regenerationAttempts
```

Rules:

1. **No human draft, review, approval or sampling.** A stored question is usable at once, and the user
   may read and edit it in the bank like any other question. The automated reviewer gate of
   [AI_VALIDATION.md](../ai/AI_VALIDATION.md) §1.1 is not a human step and has no queue.
2. **Every question is validated on its own.** One failing attempt never prevents another slot from
   being stored, and nothing is written as a `question` row before it passes the gate.
3. **A candidate that cannot be parsed is a `failed` attempt**, never a stored question. Legacy jobs
   keep their `unparsed` count ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §7).
4. **A candidate that passes the reviewer but fails §5** is refused by technical validation; the
   reviewer never edits the key or the weights (V-06 ownership is unchanged).
5. **Warnings never reject.** V-09 is recorded on the validation record of a stored question.

Job counts are canonical in [QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md) §4 (`requested`,
`created`, `approved`, `produced`, `rejected`, `failed`, `regenerationAttempts`); legacy jobs keep
`unparsed` ([GENERATION_JOBS.md](../backend/GENERATION_JOBS.md) §7). Not repeated here.

### 6.3 Dynamic eligibility

`dynamicEligible = 1` **iff** `lifecycle = 'active'` **and** the latest validation record passes for the
question's current `contentVersion` and `contentHash`. There is no per-origin rule: the same test for a
manual and an AI question (the full table is in §3.3).

### 6.4 Repair and replacement

- **Editing an `active` question** re-validates the new content (§7.1). Pass → stays `active` and
  eligible. Fail → the new version is **stored**, a failing validation record is written, the question
  becomes `quarantined`, `dynamicEligible = 0`, and the reason is recorded. The failing version is
  never lost: the user repairs from it.
- **Repairing a `quarantined` question** uses the same edit path; a passing edit returns it to `active`.
- **Replacement.** A replacement is a **new content version** of the same question, or — when
  `provenance.regeneratesQuestionId` is used — a new row; either way the old version and its history are
  retained.
- No repair path sets `active` without a passing validation record (the legacy activation path, §3.3,
  is the only other route and it validates too).

### 6.5 Quality statements are not guarantees

The app states this in the UI whenever it reports quality: **"Pemeriksaan teknis lolos, bukan jaminan
seluruh soal benar."** The mechanisms that back the statement:

1. **User reporting** — any question can be reported from a session, result or the bank
   (`POST /questions/:id/reports`).
2. **Critical reports auto-quarantine** — a report classed `critical` (`wrong_key`, `ambiguous`) moves
   the question to `quarantined` immediately, sets `dynamicEligible = 0`, and raises a notification. The
   classification is the reporting user's choice from a closed set; the app does not infer it.
3. **Non-critical reports queue for review** — stored, listed in **Kelola → Review Soal**, no state change.
4. **The final decision stays with the user** — the app never restores a question on its own, and never
   withdraws one permanently on its own. The only automatic action is the temporary quarantine in (2).
5. **Post-publication withdrawal** — a user may withdraw an `active` question at any time
   (`active → quarantined`, reason stored). It leaves the pool for future sessions at once.
6. **Repaired questions return only after a passing validation** (§6.4).

### 6.6 Active sessions are never changed

A question edit, quarantine or withdrawal **never** reaches a session that already started:
the session froze the question's content version, hash and answer key at creation (§7.1). A withdrawn
question stays in the frozen roster and is scored from the frozen content; the result screen shows no
"question withdrawn" state, because the session was valid when it ran.

---

## 7. Versions and frozen sessions

### 7.1 Editing versus sessions already started

An edit never reaches a session in progress. `contentVersion` exists so the scoring snapshot can pin
the exact content that was shown:

- Session start copies `{questionId, contentVersion, contentHash, test, competencyId, optionKeys}`
  and a frozen `AnswerKey` into the session snapshot.
- Editing the question afterwards creates `contentVersion + 1` for **future** selection; the running
  session keeps its pinned version and scores against the frozen key.
- Re-validating after an edit produces a new `ValidationRecord` keyed by the new `contentHash`.
- The scoring guarantees are canonical in `SCORING_METHODOLOGY.md` §7; this file only states that the
  fields the snapshot needs are present and non-null.

**Hash and version are computed server-side, inside the transaction.** The client never sends a hash.

**Concurrent edits.** The edit request carries `expectedVersion` (the `contentVersion` the user was
looking at). The update is conditional — `… SET "contentVersion" = "contentVersion" + 1 WHERE id = $1
AND "contentVersion" = $expected`:

- 1 row → the edit applies, the new version and its validation record are written in the same
  transaction;
- 0 rows → `409 CONFLICT reason: "stale_version"`: nothing is written and nothing is retried
  automatically. The user reloads and re-applies the edit onto the current version.

**Validation never makes stale content eligible.** A validation record applies only when its
`contentVersion` and `contentHash` equal the row's current values. Eligibility is set by the same
transaction that writes the record for the content it just wrote, so a record for version *n* can never
mark version *n+1* eligible.

**Creation race.** Two generations of identical content can reach the store at the same moment. The
create path takes a transaction-scoped advisory lock on the content hash
(`pg_advisory_xact_lock`) before its duplicate check, so two transactions of the same content run one
after the other and the second sees the first's row (V-08 then rejects it). This is a **coordination
guard, not a database guarantee**: there is no unique constraint on `contentHash`, and the lock only
covers the paths that take it — the manual create path and the AI insert path both do. A unique index
is proposed separately (see [AUDIT](../AUDIT.md)).

### 7.2 Revision history retention

- Every content version is retained with its validation record, its review entries and the edits that
  produced it. Nothing is overwritten; nothing is deleted when a new version appears.
- The bank detail screen shows the version list and, for each, the session(s) that used it.
- **Which version a session used** is readable from the session snapshot and from the bank detail
  ("dipakai di sesi …"), so a past result can always be traced to the exact wording that was scored.

---

## 8. Question Bank

### 8.1 List filters

| Filter | Values |
|---|---|
| Search text | substring over stem (and explanation when toggled) |
| Subtest | `TWK` / `TIU` / `TKP` |
| Submateri | a taxonomy leaf, or a domain roll-up |
| Difficulty | `aiInitial` band; `empirical` band as a separate filter |
| Status | `lifecycle` value |
| Creation date | from / to |

**No origin filter, no provider filter and no batch filter.** The bank does not let the user select
questions by how they were produced (Product Owner 2026-11-14). The provenance fields are still stored
(§2) and remain readable by tooling that traces a question to its job, but they are not a bank filter.

- **No saved filters in MVP.** A filter set lives in the URL/query state only; it is not persisted as a
  named view. Recorded as a non-goal ([MVP_SCOPE.md](../product/MVP_SCOPE.md) §3).
- Filters are **server-side** (the list is paginated) and return counts per facet so the UI can state
  why a filter produced an empty list.

### 8.2 Selection rules

- Sessions select `active` questions with `dynamicEligible = true`
  ([PACKAGE_SPECIFICATION.md](../product/PACKAGE_SPECIFICATION.md) §4.1).
- Selection records `contentVersion` and freezes the answer key at session start, so a later edit or
  archive cannot alter a session's score (§7.1).
- Selection filters: `configId`, `test`, `competencyId` (any level), `difficulty`. Selection never
  filters on provenance: every stored question is treated the same way.
- Selection never balances on "correctness rate" — that would leak difficulty drift into scoring
  comparisons.
- **Repeat handling is owned by** [PACKAGE_SPECIFICATION.md](../product/PACKAGE_SPECIFICATION.md) §4.2:
  previously answered questions are avoided while unseen stock suffices, and the repeat count is
  computed server-side and warned about before a tryout starts.

---

## 9. Generation metadata and regeneration

Generated content that fails validation is not silently kept. See
[QUESTION_GENERATION.md](../ai/QUESTION_GENERATION.md) for retry, batching, regeneration and failure
taxonomy. From this document's perspective, every generated question that passes §5 arrives `active`
with a complete `provenance` block, and regenerating creates a **new** question row whose
`provenance.generationId` differs and whose `provenance.regeneratesQuestionId` names the original. The
two are never merged into one row.

A replacement enters the bank through the same validation run (§5) as any other question; a repaired
version follows §6.4.
