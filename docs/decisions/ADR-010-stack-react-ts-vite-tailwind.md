# ADR-010 — React + TypeScript + Vite + Tailwind

- **Status**: Accepted (ratified 2026-12-27; the stack had already shipped)
- **Date**: 2026-11-07

## Context

The frontend stack was the candidate selected earlier, and the frontend implementation gate opened with it
in place: `frontend/` ships React 19, react-router, Vite and Tailwind. This record stayed at `Proposed`
while that happened, so the ratification is recorded now to match the shipped code.

## Decision

Accepted stack: React + TypeScript, Vite build, Tailwind for styling, react-router for navigation — as
installed in `frontend/package.json`.

## Consequences

- Design/frontend docs are written in that idiom but keep the contract (data shapes, routes, tokens)
  framework-agnostic where the framework is invisible to the contract.
- The dependencies are installed in `frontend/package.json`; [ADR-008](./ADR-008-dependency-minimalism.md)
  still governs anything added beyond them.
- See [FRONTEND_IMPLEMENTATION_PLAN.md](../frontend/FRONTEND_IMPLEMENTATION_PLAN.md) §3 for fixed-vs-chosen split.
