# Question SVG Asset Specification

Canonical source for **inline SVG illustrations** attached to a question stem or an answer option.
This document owns the asset shape, security whitelist, validation, hashing, snapshot, and rendering
rules. Business rules remain in [QUESTION_SPECIFICATION.md](./QUESTION_SPECIFICATION.md); prompt text
remains in [PROMPT_SPECIFICATION.md](../ai/PROMPT_SPECIFICATION.md); visual tokens remain in
[DESIGN_SYSTEM.md](../frontend/DESIGN_SYSTEM.md).

Decision: AUD-107 in [AUDIT.md](../AUDIT.md). This document is written before source implementation;
no code or migration is authorised by this document alone.

---

## 1. Decision summary

The Product Owner approved recommendations D-1…D-6 of
[FIGURAL_SVG_ASSET_PROPOSAL.md](../proposals/FIGURAL_SVG_ASSET_PROPOSAL.md):

| ID | Decision |
|---|---|
| D-1 | SVG is stored inline as text, not as a file path, external URL, or image-generation output. |
| D-2 | A figural question may still be textual; inline SVG is not mandatory for every figural competency. |
| D-3 | AI may generate SVG questions, but the AI generation UI stays hidden until the Product Owner reopens it. |
| D-4 | Existing figural questions are not retrofitted. Old questions remain valid as text-only questions. |
| D-5 | Each SVG markup string is limited to 16 KiB. Oversized markup is rejected, never truncated. |
| D-6 | The content hash formula is extended only for records that have an asset. Old asset-less records keep their existing hash identity. Adding or changing an asset is a content change and bumps `contentVersion`. |

Additional Product Owner decisions:

- SVG may appear on a question stem and on individual answer options.
- The frontend renders SVG through **DOMPurify** after backend validation. The backend remains the
  authority for question validity; DOMPurify is a rendering safety boundary, not a second validator
  that can override backend data.

---

## 2. Asset shape

```ts
type SvgInlineAsset = {
  kind: 'svg';
  markup: string; // one complete <svg>...</svg> document, ≤ 16 KiB
  alt: string;    // required, non-empty, describes the illustration
};
```

An asset is optional:

```ts
type QuestionStemAsset = SvgInlineAsset | undefined;
type QuestionOptionAsset = SvgInlineAsset | undefined;
```

Compatibility rule:

- A record with no asset is valid text-only content.
- A record with `kind: 'image' | 'table'` from the older `asset?: { ref, kind, alt }` contract remains
  readable for historical data. New AI-generated illustrations use `kind: 'svg'` only.
- `ref`, external URL, `data:` URI, and file-backed SVG are not valid for new generated assets.

### 2.1 Placement

| Location | Rule |
|---|---|
| `question.stem.asset` | Optional inline illustration referenced by the stem. |
| `question.options[].asset` | Optional inline illustration for a multiple-choice option. |
| `session_snapshot.questionsJson[]` | Freezes stem asset and option assets exactly as they were at session creation. |
| `GET /sessions/:id` runner payload | Returns the frozen stem/option assets for rendering during the exam. |
| `GET /sessions/:id/questions?ids=...` | Returns the frozen stem/option assets in the review block; explanation remains governed by the existing strict version rule. |

The same asset type is used at every location. The backend never derives a new asset from the live
question row while serving a submitted session.

---

## 3. Authoring and generation

AI may decide whether a question needs an illustration. When no illustration is needed, the model must
omit the asset fields and return ordinary text. When an illustration is needed, the model must return
complete inline SVG in the asset fields.

Rules:

1. A generated SVG must be consistent with the stem, options, key, and explanation. The SVG must not
   contradict numbers, labels, ordering, or relationships stated in the text.
2. A question that needs an illustration but has no asset, has an invalid asset, or has an asset that
   fails validation is **not stored as a complete question**. It is counted as `rejected` in the
   existing generation report. There is no placeholder, fallback image, or silent repair.
3. The AI generation UI stays hidden. The backend prompt and validator may be implemented and tested
   without restoring the menu or routes to the active UI.
4. Prompt wording and JSON shape are a new prompt version. The existing `question.twk_2026` prompt
   version 1 is not edited.

---

## 4. Security whitelist — V-14

V-14 is a blocking technical validation check. It runs on every asset-bearing question, whether the
asset came from AI or manual authoring.

### 4.1 Structural requirements

- `alt` must be a non-empty string after trimming.
- `markup` must be a string.
- `markup.length` must be greater than zero and at most 16 KiB (`16384` bytes when encoded as UTF-8).
- `markup` must parse as XML with exactly one root element named `svg`.
- The root must declare the SVG namespace (`xmlns="http://www.w3.org/2000/svg"`).
- The validated output must not contain comments, processing instructions, or a DOCTYPE.

### 4.2 Allowed elements

Only these SVG elements are allowed:

```text
svg, g, defs, use,
path, circle, rect, line, polyline, polygon,
ellipse, text, tspan
```

Any other element is rejected. In particular: `script`, `foreignObject`, `image`, `a`, `style`,
`animate`, `animateTransform`, `animateMotion`, `set`, `iframe`, `object`, and `embed` are forbidden.

### 4.3 Allowed attributes

Only these attributes are allowed:

```text
xmlns, viewBox, id,
x, y, width, height, rx, ry,
cx, cy, r,
x1, y1, x2, y2,
points, d, transform,
fill, fill-opacity, fill-rule,
stroke, stroke-width, stroke-opacity, stroke-linecap,
stroke-linejoin, stroke-dasharray, stroke-dashoffset,
opacity, clip-rule,
font-family, font-size, text-anchor, dominant-baseline
```

`class` and `style` are not allowed. Presentation values must be plain values. `currentColor` and
design-system colour tokens are the preferred colour sources.

### 4.4 Forbidden content

Reject the markup if any of the following appears:

- an element not in §4.2;
- an attribute not in §4.3;
- an attribute name beginning with `on` (event handler);
- `href` or `xlink:href`, except `use` targeting an internal `#id` fragment already present in the same
  SVG;
- `javascript:`, `data:`, `file:`, `blob:`, or any external URL scheme;
- `url(...)` references;
- `<style>`, CSS declarations, or external font references;
- `foreignObject`, HTML namespaces, or embedded HTML;
- prohibited claims from `QUESTION_SPECIFICATION.md` §5 such as official-exam wording or official
  logo claims, whether in visible `<text>` or elsewhere in the markup;
- nested `<svg>` roots.

Validation must be structural, not a single regex. A parser/allowlist walk is required on the backend.
DOMPurify on the frontend is mandatory for rendering but does not replace this check.

---

## 5. Hashing and versioning

The content hash remains:

```text
sha256([stem, options, explanation])
```

for asset-less questions, preserving all existing hashes and validation records.

For a question with a stem asset or any option asset, the content hash is:

```text
sha256([stem, options, explanation, stemAsset, optionAssets])
```

where `stemAsset` is `null` when absent and `optionAssets` is the ordered array of option asset values
or `null` for each option. The hash input uses the canonical validated asset form (`kind`, `markup`,
`alt`), not the raw model response and not rendered HTML.

Consequences:

- Adding, removing, or changing an asset changes the content hash.
- A changed hash requires a new `contentVersion` and a passing validation record.
- The validator version string must distinguish the asset-aware rule from the previous validator.
- Duplicate detection and near-duplicate checks use the asset-aware hash for asset-bearing records and
  the old hash for asset-less records. Asset-less questions are never compared against a different
  hash formula as if they were identical.

---

## 6. Persistence and snapshot

`question` and `question_version` each gain a nullable `assetJson` column. The JSON contains stem and
option assets in one canonical object. New migrations are additive; the baseline migration is not
edited.

The snapshot freezes the asset object inside each `questionsJson` entry. During scoring, rendering,
and review, the app reads the frozen asset. The live question row is never consulted to replace a
frozen asset.

Backup includes the asset because it is stored in the database row. No separate asset store is
introduced.

---

## 7. Rendering

Frontend rendering must:

1. pass trusted backend SVG markup through DOMPurify with the same allowlist as §4;
2. never use raw `innerHTML` with unsanitized markup;
3. render SVG with `role="img"` and `aria-label` from `alt`;
4. keep assets optional so old text-only questions render unchanged;
5. keep SVG responsive using `max-width: 100%`, `height: auto`, and a scrollable or width-limited
   container where needed;
6. preserve readability on desktop and mobile; never crop critical labels;
7. freeze interaction: no clickable, focusable, animated, or scripted elements;
8. show option-level assets only in the option that owns them, including in review and result screens.

If an asset fails frontend sanitization, the UI renders an explicit unavailable-asset notice with the
`alt` text. It does not revalidate, repair, or substitute another image.

---

## 8. Failure handling

| Condition | Result |
|---|---|
| Model says an illustration is needed but returns no asset | Question rejected |
| SVG fails XML parsing or V-14 | Question rejected |
| SVG exceeds 16 KiB | Question rejected |
| SVG contradicts text data | Question rejected when detected by validation; never knowingly stored |
| Frontend sanitization removes unsafe content | Asset unavailable notice; no script execution |
| Old question has no asset | Valid text-only question |

A failed asset never makes a session unscorable by itself, because such a question is never published
into the active bank. Once a question is active and sessions exist, its frozen asset remains immutable
for those sessions.

---

## 9. Open implementation constraints

The following are not decided by this document:

- whether every AI prompt batch must request assets or only competency-selected batches;
- exact DOMPurify configuration object names;
- exact column name beyond the recommended `assetJson`;
- whether generation-job reports expose an asset-specific rejection count;
- whether the hidden generation UI is restored.

Those decisions require a separate Product Owner or technical decision before implementation.
