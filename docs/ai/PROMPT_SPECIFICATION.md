# Prompt Specification

Canonical source for **every prompt template** the app sends to a provider. Prompts are versioned and
their ground-truth content traces to
[CPNS_2026_REGULATIONS.md](../examination/CPNS_2026_REGULATIONS.md) and
[COMPETENCY_TAXONOMY.md](../examination/COMPETENCY_TAXONOMY.md); no other document defines prompt text.

---

## 1. Rules

1. **Versioned.** Each template has `id` + `version`. A change is a new version, never an edit — a
   generation job records the exact `promptTemplateId` + `promptVersion` it ran with (provenance).
2. **Grounded.** Templates may only assert exam facts that are tiered in
   [CPNS_2026_REGULATIONS.md](../examination/CPNS_2026_REGULATIONS.md). A template that contains an
   `UNVERIFIED` fact marks it "not confirmed — base on general knowledge, do not present as official".
3. **Injected from data.** Competency goals come from
   [COMPETENCY_TAXONOMY.md](../examination/COMPETENCY_TAXONOMY.md) §6 verbatim; the template has a
   `{{goal}}` slot, not a hard-coded description.
4. **JSON contract in the template.** The template names the exact output schema and the fallback when
   `json_object` mode is unsupported (emit JSON fenced in a code block). Schema is validated by
   [AI_VALIDATION.md](./AI_VALIDATION.md) and then [QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5.
   Inline SVG illustration fields, when used, follow [QUESTION_SVG_ASSET_SPECIFICATION.md](../examination/QUESTION_SVG_ASSET_SPECIFICATION.md);
   that document owns the SVG shape and V-14 security rule.
5. **No secrets.** Templates never contain provider keys or URLs.

## 2. Template inventory

| id | Task | Purpose |
|---|---|---|
| `question.twk/tkp/tiu` | `question` | Generate a stem + 5 options + answer key for one competency |
| `question_review` | `question_review` | Independent review of a generated candidate: solver call, then auditor call |
| `explanation` | `explanation` | Explain the rationale behind a keyed/weighted answer |
| `material` | `material` | Draft a learning material for a weak competency |
| `analysis` | `analysis` | (optional) NL summary of a result, strictly from supplied numbers |

**Versions in use by `reviewed_v1`** ([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §1): generator
`question.twk_2026` **v6**, reviewer `question_review` **v2**. A job already in flight keeps the
version recorded on it (`@3`–`@5`); versions 1–5 are retained unedited for the provenance of
questions they produced (v2 was the prior SVG-contract version, v3 added the reviewed workflow's
regeneration context, v4 replaced free-prose explanation with `optionRationale` and introduced the
structured `visualSpec`, v5 closed two contract failures in prose). The reviewer has **two prompt
shapes under one template id** because both calls share the same review task and rubric; both are at
the same `version`.

v5 kept the v4 contract unchanged and removed two prose-level ways to fail it, both seen in
production: `optionRationale` was stated as mandatory for every test with TKP told to repeat the same
sentence in `answerKey.optionJustifications` (`option_rationale_missing`), and `visualSpec` forbade
option letters or labels inside the spec (`visual_spec_*_glyph`). v6 replaces the first rule with
derivation: a TKP candidate carries `optionRationale` only, and the server copies it into
`answerKey.optionJustifications` — see §3.1. v2 of the reviewer adds the language rule
(full-sentence stem, no telegram style, standard spelling) and the TKP rule that adjacent weights
need a checkable differentiator.

This document specifies structure and invariant text; the exact wording is a seed-data file (mock
`frontend/src/mocks/prompts.ts`, backend `prompt_templates` table) that derives from here. Prompt
builders: `backend/src/prompts/question.v6.js`, the retained `backend/src/prompts/question.v5.js`,
`backend/src/prompts/question.v4.js` and `backend/src/prompts/question.v3.js`, and
`backend/src/prompts/reviewer.v1.js`.

### 2.1 Reviewer prompts (v2)

The reviewer is the **same global model** as the generators, in **two separate contexts**; the split is
what makes the review independent ([AI_VALIDATION.md](./AI_VALIDATION.md) §1.1).

| Aspect | Solver call | Auditor call |
|---|---|---|
| Sees | test, competency, **target** difficulty, rubric anchors, stem, options and their assets | the above plus the **full candidate** (`answerKey`/`optionScores`, `optionJustifications`, `explanation`), **plus** the solver's JSON result |
| Never sees | answer key, option scores, explanation, the generator's difficulty claim, generator identity, provenance | — (receives the candidate as generated) |
| Returns | `selectedOption` / `tkpRanking`, `reasoning`, `k1`/`k2`/`k3` scores with reasons | `decision` (`PASS`/`REJECT`), `issues[]` (`answer_key`, `explanation`, `option`, `ambiguity`, `difficulty`, `other`), `instructions[]` |
| Explicitly forbidden | computing a total or band | accepting the solver's claim without checking the item; coercing a score |

The solver prompt states the answer of TWK/TIU is a single option and TKP is a ranking; it is **not**
told the key exists. The auditor prompt instructs it to check the key, the explanation, every option,
ambiguity and the difficulty band, and to reject when the band computed from the rubric does not equal
the target. Neither prompt returns a band that the pipeline uses — the main process recomputes it
([QUESTION_GENERATION.md](./QUESTION_GENERATION.md) §1, `scoreDifficulty`).

Both prompts use the same JSON-contract rules as §1 rule 4 and the same fence fallback as §4.

## 3. Question template — structure (canonical)

For a competency node `C` in test `T`, with `{{goal}}` from the taxonomy and `{{count}}` questions:

```
[system] Anda menyusun soal latihan. Bahasa Indonesia. Format JSON saja.
Konteks: ini soal LATIHAN AI, bukan soal resmi CPNS/BKN.

[user]
Buat {{count}} soal pilihan ganda untuk kompetensi:
  test: {{T}}
  kompetensi: {{label.id}}
  tujuan resmi kompetensi (untuk dasar, bukan untuk dicantumkan): {{goal}}
  tingkat kesulitan yang diminta: {{difficulty}}

  Rubrik kesulitan (wajib; jumlahkan K1+K2+K3, atau K1+K2+K3' untuk TKP):
  K1 langkah: 0 = satu recall/operasi; 1 = 2-3 langkah jelas; 2 = >=4 langkah, bercabang, atau dua aturan digabung.
  K2 transformasi: 0 = jawaban langsung; 1 = satu terjemahan (teks->tabel, rumus->nilai, premis->kesimpulan);
     2 = beberapa terjemahan atau representasi antara (encoding, urutan, model).
  K3 distraktor (TWK/TIU): 0 = jelas salah; 1 = masuk akal tetapi gugur dengan satu cek;
     2 = near-miss, memakai kesalahan umum, tiap opsi harus diperiksa.
  K3' opsi (TKP): 0 = satu opsi jelas terbaik; 1 = dua opsi bersaing; 2 = >=3 opsi dapat dipertahankan, trade-off halus.
  Total 0-2 = mudah, 3-4 = sedang, 5-6 = susah. Soal harus benar-benar berada pada label {{difficulty}}.
  Jangan menaikkan kesulitan dengan stem panjang, jebakan bahasa, atau ambiguitas; itu cacat kualitas, bukan kesulitan.

Setiap soal:
- 5 opsi bertanda A, B, C, D, E.
- Untuk TKP (Tes Karakteristik Pribadi): skenario perilaku; setiap opsi diberi bobot 1–5
  (5 = paling tepat), tanpa opsi bernilai 0. Sertakan juga "optionJustifications": untuk SETIAP
  huruf opsi, satu kalimat mengapa opsi itu memperoleh bobot tersebut.
- Untuk TWK/TIU: tepat satu jawaban benar; tanpa "optionJustifications".
- Kunci jawaban disertakan sebagai struktur optionScores (lihat skema).
- TIDAK menuliskan "Soal Resmi", "Soal CPNS/BKN", atau logo resmi.

Output JSON sesuai skema:
{ "questions": [ { "stem": ..., "options": [{"key":"A","text":...}, ...],
  "answerKey": { "optionScores": {...}, "optionJustifications": {"A": "...", ...},
                 "unansweredScore": 0, "maxScore": 5 },
  "explanation": ... } ] }
```

`optionJustifications` is TKP-only and belongs to the answer key
([QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §1.2); it is what the review screen
shows beside each option's weight.

The factual content slot `{{goal}}` and the prohibition on official framing are invariant; the rest is
wording. A CPNS-2026 instrument change updates the taxonomy data, not this template body.

The difficulty anchors above restate the three-criteria rubric of
[QUESTION_SPECIFICATION](../examination/QUESTION_SPECIFICATION.md) §1.1.1. That section owns the
criteria and bands; this template only carries the compact anchors the model needs.

**The requested label is now enforced, not a hint.** Versions 3 and 4 are used with the `reviewed_v1` gate: the
reviewer scores `k1`/`k2`/`k3`, the main process recomputes the band, and a candidate whose band differs
from the slot's target difficulty is **refused** ([AI_VALIDATION.md](./AI_VALIDATION.md) §1.1). The
empirical band still later replaces the authoring label for analytics when the question's own sample is
reportable ([ANALYTICS_ENGINE.md](../backend/ANALYTICS_ENGINE.md) §4.1).

Version 3 adds a **regeneration context**: when attempt `n > 1`, the prompt also receives the reviewer's
`issues[]`/`instructions[]` and the rejected candidate, and is instructed to produce a complete
replacement rather than a paraphrased edit. Version 3 keeps the version-2 SVG contract unchanged,
including the 16 KiB markup limit and the requirement that SVG is never a placeholder
([QUESTION_SVG_ASSET_SPECIFICATION.md](../examination/QUESTION_SVG_ASSET_SPECIFICATION.md)).

TKP key text has exactly one source: `optionRationale`. `normalizeReviewedCandidate` copies the five
sentences into `answerKey.optionJustifications` for TKP, so a v6 candidate that omits the field and a
v5-or-earlier candidate that supplies it both store the same key, and the rationale wins if the two
disagree. `answerKey.optionJustifications` stays required on the stored key (V-13); TWK/TIU keys
carry none.

### 3.1 Version 4 output contract (also v5/v6)

Version 4 removes the two places where model prose and model geometry could disagree with the key:

| Field | v4 rule |
|---|---|
| `optionRationale` | Required, exactly the five option keys, each a non-empty string. It replaces the free `explanation`. The server composes one explanation from the key and this map; it is the only stored `explanation` ([QUESTION_SPECIFICATION.md](../examination/QUESTION_SPECIFICATION.md) §5.1 V-15) |
| `explanation` | Forbidden in a v4 response. A v4 item carrying it is a `schema_violation`, not a candidate whose text is trusted |
| `needsVisual` | Boolean. `true` means the item needs an illustration and requires `visualSpec`; a visual reference in the stem without an asset is refused by V-16 |
| `visualSpec` | Closed vocabulary only: `kind: "shape_sequence"`, 2–10 `sequence` glyphs, five `options` glyphs, and an `answer`. The server renders it; the model's `answer` is a cross-check, never read by the renderer. The glyph list and V-17 are canonical in [QUESTION_SVG_ASSET_SPECIFICATION.md](../examination/QUESTION_SVG_ASSET_SPECIFICATION.md) §3 |
| `assets`, `stemAsset`, `optionAssets` | Forbidden in a v4 response. Raw model SVG is refused (`raw_svg_not_allowed`); only the server renderer produces assets |

v5 keeps this contract byte-for-byte; it changes only the instruction prose above. v6 keeps it as
well and changes only where the TKP key text comes from (server derivation, above).

The v4 prompt keeps the v3 difficulty anchors and regeneration block. A legacy v2/v3 path remains
selectable only for a job whose recorded `promptVersion` ends in `5`/`4`/`3`/`2`; new reviewed jobs
record `question.twk_2026@6`.

## 4. Fallback when JSON mode unsupported

The template appends: *"Jika mode JSON tidak tersedia, keluarkan JSON di dalam fence ```json```."*
The parser accepts either, per [AI_VALIDATION.md](./AI_VALIDATION.md).