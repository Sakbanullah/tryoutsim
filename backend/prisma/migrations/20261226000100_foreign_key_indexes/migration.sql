-- PostgreSQL does not index a foreign key by itself; these are the FK and sort columns the audit measured as
-- sequential scans (AUD-122): child lookups, parent delete checks and the session history order.

-- Answer lookups by question (review, purge question scope, question delete checks).
CREATE INDEX "answer_sheet_questionId_idx" ON "answer_sheet" ("questionId");

-- A package's sessions (package delete checks, purge package scope) and a config's sessions.
CREATE INDEX "session_packageId_idx" ON "session" ("packageId");
CREATE INDEX "session_examConfigId_idx" ON "session" ("examConfigId");

-- `GET /sessions` orders by start time across every status; P-3 covers the submitted subset only.
CREATE INDEX "session_startedAt_idx" ON "session" ("startedAt");

-- Question bank per competency (delete checks, competency-scoped stock).
CREATE INDEX "question_competencyId_idx" ON "question" ("competencyId");

-- Provider delete checks and job filtering by provider.
CREATE INDEX "generation_job_providerId_idx" ON "generation_job" ("providerId");
