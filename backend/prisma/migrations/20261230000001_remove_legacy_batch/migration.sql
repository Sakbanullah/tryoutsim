-- Remove the legacy batch generation path: reviewed_v1 is the only generation workflow.
ALTER TABLE "generation_job" ALTER COLUMN "workflowVersion" SET DEFAULT 'reviewed_v1';

DROP TABLE "generation_batch";
