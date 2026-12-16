# ADR-012 — Inline SVG question assets

Status: Accepted · Date: 2026-12-16 · Owner: Product Owner · Related: AUD-107

## Context

TryoutSim must support visual questions such as geometry, figural sequences, diagrams, charts, and
spatial reasoning. The previous `asset?: { ref, kind, alt }` contract pointed at an external or
server-side file. A file reference cannot be reproduced from a frozen session snapshot: the file may
change, move, disappear, or remain outside the content hash. That breaks the project's snapshot
integrity and backup guarantees.

The Product Owner approved D-1…D-6 of
[FIGURAL_SVG_ASSET_PROPOSAL.md](../proposals/FIGURAL_SVG_ASSET_PROPOSAL.md) and added decisions for
option-level SVG and DOMPurify rendering.

## Decision

1. New visual question assets are **inline SVG text**, stored as JSON on the question row and copied
   into the session snapshot. No external image URL, file path, data URI, or image-generation provider
   is used for this feature.
2. SVG may be attached to a question stem or an individual answer option. Both are optional; old
   text-only questions remain valid and are not retrofitted.
3. The content hash is unchanged for asset-less questions. For asset-bearing questions, the canonical
   asset object is included in the hash. Adding or changing an asset bumps `contentVersion`.
4. Backend validation uses a structural XML/allowlist check (V-14) and rejects scripts, event handlers,
   external references, forbidden elements, oversized markup, and invalid `alt` text.
5. Frontend rendering uses DOMPurify plus the same allowlist. Raw unsanitized markup is never injected.
   A failed sanitization shows an unavailable-asset notice with `alt`; it does not modify the question.
6. AI may generate SVG. The AI generation UI remains hidden until a separate Product Owner decision;
   backend prompt and validator work does not reopen the UI.
7. The 16 KiB per-markup limit is accepted. A question that needs an illustration but fails to produce
   valid SVG is rejected, not stored with a placeholder.

## Consequences

- `question` and `question_version` require a new nullable `assetJson` column.
- Snapshot and review contracts must freeze and return stem/option assets.
- Prompt output gains a new versioned contract; the existing prompt version is not edited.
- Frontend gains a DOMPurify dependency and shared asset renderers for runner, review, and result.
- Existing hashed questions keep their hashes. No destructive backfill is authorised.

Canonical rules: [QUESTION_SVG_ASSET_SPECIFICATION.md](../examination/QUESTION_SVG_ASSET_SPECIFICATION.md).

## Alternatives considered

- File-backed assets: rejected because they are not reproducible from the frozen snapshot.
- Base64 `data:` URI: rejected because markup cannot be inspected element by element and size grows.
- External image-generation provider: out of scope, costly, and does not solve snapshot integrity.
