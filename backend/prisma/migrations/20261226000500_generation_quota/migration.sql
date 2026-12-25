-- Generation quota (AUD-14): a job now carries when it was requested, so the 24-hour allowance is a count over a
-- timestamp instead of an in-memory counter that a restart would forget.

ALTER TABLE "generation_job" ADD COLUMN "createdAt" TEXT;

UPDATE "generation_job"
SET "createdAt" = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

ALTER TABLE "generation_job" ALTER COLUMN "createdAt" SET NOT NULL;

CREATE INDEX "generation_job_createdAt_idx" ON "generation_job" ("createdAt");
