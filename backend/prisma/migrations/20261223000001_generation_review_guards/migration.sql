-- Guards the 20261223000000_generation_review migration left out (schema contract C-24, D-5).
-- Additive except for the redundant index, whose columns are the prefix of the existing
-- unique index on (jobId, slotIndex, attemptNo, kind).

ALTER TABLE "generation_job" ADD CONSTRAINT "generation_job_workflow_version_check"
  CHECK ("workflowVersion" IN ('legacy', 'reviewed_v1'));

ALTER TABLE "generation_attempt" ALTER COLUMN "competencyId" TYPE TEXT COLLATE "C";

DROP INDEX "generation_attempt_jobId_slotIndex_attemptNo_idx";
