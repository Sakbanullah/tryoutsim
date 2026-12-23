-- The specialist-generators / central-judge experiment is its own workflow
-- version, so `reviewed_v1` keeps its prompt selection and event semantics.
-- Additive: the accepted set only grows, and no row is rewritten.

ALTER TABLE "generation_job" DROP CONSTRAINT "generation_job_workflow_version_check";

ALTER TABLE "generation_job" ADD CONSTRAINT "generation_job_workflow_version_check"
  CHECK ("workflowVersion" IN ('legacy', 'reviewed_v1', 'specialist_v1'));
