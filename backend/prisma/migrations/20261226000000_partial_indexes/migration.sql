-- D-8: the five partial indexes DATABASE_SCHEMA §3.5 names (P-1…P-5). Performance objects only; no invariant
-- depends on them. Each predicate is the hot query the audit measured as a sequential scan (AUD-121).

-- P-1: roster selection (session.js eligibleQuestions) filters active + dynamically eligible.
CREATE INDEX "question_active_dynamic_test_id_idx"
  ON "question" ("test", "id")
  WHERE "lifecycle" = 'active' AND "dynamicEligible" = 1;

-- P-2: start-up reconciliation and retry read queued/running jobs by status.
CREATE INDEX "generation_job_status_id_idx"
  ON "generation_job" ("status", "id")
  WHERE "status" IN ('queued', 'running');

-- P-3: analytics and session history read submitted sessions by start time.
CREATE INDEX "session_submitted_startedAt_idx"
  ON "session" ("startedAt")
  WHERE "status" = 'submitted';

-- P-4: the owner's unresolved reports.
CREATE INDEX "question_report_open_questionId_idx"
  ON "question_report" ("questionId")
  WHERE "resolution" IS NULL;

-- P-5: the unread notification list.
CREATE INDEX "notification_unread_createdAt_idx"
  ON "notification" ("createdAt")
  WHERE "readAt" IS NULL;
