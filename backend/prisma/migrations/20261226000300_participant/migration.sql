-- Participant identity (PO decision 2026-12-26, AUD-136). A learner is an opaque cookie, not an account; the session
-- rows carry the participant so one browser's history is never readable from another.

CREATE TABLE "participant" (
    "id" TEXT COLLATE "C" NOT NULL,
    "tokenHash" TEXT COLLATE "C" NOT NULL,
    "createdAt" TEXT NOT NULL,
    "lastSeenAt" TEXT NOT NULL,

    CONSTRAINT "participant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "participant_tokenHash_key" UNIQUE ("tokenHash")
);

-- Nullable: sessions created before participants existed keep no owner and stay invisible to every learner.
ALTER TABLE "session" ADD COLUMN "participantId" TEXT;

ALTER TABLE "session" ADD CONSTRAINT "session_participantId_fkey"
  FOREIGN KEY ("participantId") REFERENCES "participant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "session_participantId_startedAt_idx" ON "session" ("participantId", "startedAt" DESC);
