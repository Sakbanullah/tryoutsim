-- SEC-14: the repeat index was keyed by `questionId` alone, so a question one learner answered read as
-- "seen" for every other learner, and deleting a session left its counts behind. Key it by participant,
-- rebuild it from the stored answer sheets (DATABASE_SCHEMA: derived, rebuilt on demand), and recompute the
-- affected rows inside the only function that deletes a session.

DROP TABLE "observed_question_history";

CREATE TABLE "observed_question_history" (
    "participantId" TEXT NOT NULL DEFAULT '',
    "questionId" TEXT COLLATE "C" NOT NULL,
    "lastAnsweredAt" TEXT,
    "answerCount" INTEGER NOT NULL,

    CONSTRAINT "observed_question_history_pkey" PRIMARY KEY ("participantId", "questionId"),
    CONSTRAINT "observed_question_history_count_check" CHECK ("answerCount" >= 0)
);

-- A session without a participant (created before participants existed) buckets under the empty string.
INSERT INTO "observed_question_history" ("participantId", "questionId", "lastAnsweredAt", "answerCount")
SELECT coalesce(s."participantId", ''), a."questionId", max(s."submittedAt"), count(*)::int
FROM "answer_sheet" a
JOIN "session" s ON s."id" = a."sessionId"
WHERE a."selectedOption" IS NOT NULL
  AND s."status" = 'submitted'
GROUP BY 1, 2;

CREATE OR REPLACE FUNCTION tryoutsim.delete_session(p_session_id text) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  s public."session"%ROWTYPE;
  answer_count int;
  v_participant text;
  v_questions text[];
BEGIN
  SELECT * INTO s FROM public."session" WHERE "id" = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_participant := coalesce(s."participantId", '');
  SELECT count(*) INTO answer_count FROM public."answer_sheet" WHERE "sessionId" = p_session_id;
  SELECT coalesce(array_agg(DISTINCT "questionId"), '{}') INTO v_questions
    FROM public."answer_sheet"
   WHERE "sessionId" = p_session_id AND "selectedOption" IS NOT NULL;

  -- Content-free tombstone first: if anything below fails, it rolls back too.
  INSERT INTO public."session_deletion"
    ("id", "sessionId", "mode", "configId", "configVersion", "startedAt", "finishedAt",
     "questionCount", "deletedAt", "deletionKind")
  VALUES
    (gen_random_uuid()::text, p_session_id, s."mode", s."examConfigId", s."configVersion",
     s."startedAt", coalesce(s."submittedAt", s."startedAt"), answer_count,
     to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'user_delete');

  DELETE FROM public."answer_sheet"     WHERE "sessionId" = p_session_id;
  DELETE FROM public."score_result"     WHERE "sessionId" = p_session_id;
  DELETE FROM public."session_snapshot" WHERE "sessionId" = p_session_id;
  DELETE FROM public."session"          WHERE "id" = p_session_id;

  -- The deleted session may be the only one behind some of these rows, so rebuild the owner's rows from
  -- what remains (SEC-14: a deleted session must not keep a question marked as answered).
  IF array_length(v_questions, 1) > 0 THEN
    DELETE FROM public."observed_question_history"
     WHERE "participantId" = v_participant AND "questionId" = ANY(v_questions);

    INSERT INTO public."observed_question_history" ("participantId", "questionId", "lastAnsweredAt", "answerCount")
    SELECT v_participant, a."questionId", max(s2."submittedAt"), count(*)::int
    FROM public."answer_sheet" a
    JOIN public."session" s2 ON s2."id" = a."sessionId"
    WHERE a."questionId" = ANY(v_questions)
      AND a."selectedOption" IS NOT NULL
      AND s2."status" = 'submitted'
      AND coalesce(s2."participantId", '') = v_participant
    GROUP BY a."questionId";
  END IF;

  RETURN true;
END $$;

REVOKE ALL ON FUNCTION tryoutsim.delete_session(text) FROM PUBLIC;
