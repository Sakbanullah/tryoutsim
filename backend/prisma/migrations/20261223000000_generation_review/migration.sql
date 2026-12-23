-- Reviewed generation workflow (`reviewed_v1`) provenance (GENERATION_JOBS §5).
-- Additive only: legacy jobs keep `workflowVersion = 'legacy'` and a NULL difficulty plan.
-- No table rewrite and no backfill.

ALTER TABLE "generation_job" ADD COLUMN "difficultyPlanJson" TEXT;
ALTER TABLE "generation_job" ADD COLUMN "workflowVersion" TEXT NOT NULL DEFAULT 'legacy';

-- Append-only event log: the app inserts one row per attempt event and never
-- updates or deletes one (the `stored` row is the final event of a slot).
CREATE TABLE "generation_attempt" (
    "id" TEXT COLLATE "C" NOT NULL,
    "jobId" TEXT COLLATE "C" NOT NULL,
    "slotIndex" INTEGER NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "competencyId" TEXT NOT NULL,
    "difficulty" TEXT NOT NULL,
    "decision" TEXT,
    "candidateJson" TEXT,
    "reviewJson" TEXT,
    "rawResponseRef" TEXT,
    "reviewerRawRef" TEXT,
    "solverRawRef" TEXT,
    "auditorRawRef" TEXT,
    "generatorPromptVersion" TEXT,
    "reviewerPromptVersion" TEXT,
    "modelId" TEXT,
    "questionId" TEXT COLLATE "C",
    "replacesSlotIndex" INTEGER,
    "failureCategory" TEXT,
    "createdAt" TEXT NOT NULL,

    CONSTRAINT "generation_attempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "generation_attempt_jobId_fkey"
      FOREIGN KEY ("jobId") REFERENCES "generation_job"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "generation_attempt_kind_check"
      CHECK ("kind" IN ('generated', 'reviewed', 'technical_reject', 'duplicate', 'failed', 'stored')),
    CONSTRAINT "generation_attempt_agent_check"
      CHECK ("agent" IN ('A', 'B')),
    CONSTRAINT "generation_attempt_difficulty_check"
      CHECK ("difficulty" IN ('easy', 'medium', 'hard')),
    CONSTRAINT "generation_attempt_slot_index_check"
      CHECK ("slotIndex" >= 0),
    CONSTRAINT "generation_attempt_attempt_no_check"
      CHECK ("attemptNo" BETWEEN 1 AND 4),
    CONSTRAINT "generation_attempt_decision_check"
      CHECK ("decision" IS NULL OR "decision" IN ('pass', 'reject')),
    CONSTRAINT "generation_attempt_replaces_slot_index_check"
      CHECK ("replacesSlotIndex" IS NULL OR "replacesSlotIndex" >= 0)
);

CREATE UNIQUE INDEX "generation_attempt_jobId_slotIndex_attemptNo_kind_key"
  ON "generation_attempt"("jobId", "slotIndex", "attemptNo", "kind");

CREATE INDEX "generation_attempt_jobId_slotIndex_attemptNo_idx"
  ON "generation_attempt"("jobId", "slotIndex", "attemptNo");
