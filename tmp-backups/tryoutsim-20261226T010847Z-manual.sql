-- tryoutsim-backup: {"kind":"tryoutsim-backup","version":1,"format":"plain-sql","schemaVersion":14,"createdAt":"2026-12-26T01:08:47.124Z","sha256":"29e06330322eec9dc1b1d643a596511c4c298a121c240d0f072429d250622df7","bytes":84457,"tables":["exam_config","question","package","package_version","session","session_snapshot","answer_sheet","score_result","provider","notification","material","material_version"]}
--
-- PostgreSQL database dump
--

\restrict 3A5kdhyJYe32CBbznzS8rckRsIBSDCgMSlyoVdws5rT8epnLIzrIgGT5v0q98LH

-- Dumped from database version 18.6
-- Dumped by pg_dump version 18.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

ALTER TABLE IF EXISTS ONLY public.validation_record DROP CONSTRAINT IF EXISTS "validation_record_questionId_fkey";
ALTER TABLE IF EXISTS ONLY public.thresholds DROP CONSTRAINT IF EXISTS "thresholds_examConfigId_fkey";
ALTER TABLE IF EXISTS ONLY public.session_snapshot DROP CONSTRAINT IF EXISTS "session_snapshot_sessionId_fkey";
ALTER TABLE IF EXISTS ONLY public.session DROP CONSTRAINT IF EXISTS "session_participantId_fkey";
ALTER TABLE IF EXISTS ONLY public.session DROP CONSTRAINT IF EXISTS "session_packageId_fkey";
ALTER TABLE IF EXISTS ONLY public.session DROP CONSTRAINT IF EXISTS "session_examConfigId_fkey";
ALTER TABLE IF EXISTS ONLY public.secret_ref DROP CONSTRAINT IF EXISTS "secret_ref_providerId_fkey";
ALTER TABLE IF EXISTS ONLY public.score_result DROP CONSTRAINT IF EXISTS "score_result_sessionId_fkey";
ALTER TABLE IF EXISTS ONLY public.question_version DROP CONSTRAINT IF EXISTS "question_version_questionId_fkey";
ALTER TABLE IF EXISTS ONLY public.question_review DROP CONSTRAINT IF EXISTS "question_review_questionId_fkey";
ALTER TABLE IF EXISTS ONLY public.question_report DROP CONSTRAINT IF EXISTS "question_report_questionId_fkey";
ALTER TABLE IF EXISTS ONLY public.question DROP CONSTRAINT IF EXISTS "question_competencyId_fkey";
ALTER TABLE IF EXISTS ONLY public.provisional_approval DROP CONSTRAINT IF EXISTS "provisional_approval_configId_fkey";
ALTER TABLE IF EXISTS ONLY public.package_version DROP CONSTRAINT IF EXISTS "package_version_packageId_fkey";
ALTER TABLE IF EXISTS ONLY public.owner_session DROP CONSTRAINT IF EXISTS "owner_session_ownerId_fkey";
ALTER TABLE IF EXISTS ONLY public.material_version DROP CONSTRAINT IF EXISTS "material_version_materialId_fkey";
ALTER TABLE IF EXISTS ONLY public.generation_job DROP CONSTRAINT IF EXISTS "generation_job_providerId_fkey";
ALTER TABLE IF EXISTS ONLY public.generation_batch DROP CONSTRAINT IF EXISTS "generation_batch_jobId_fkey";
ALTER TABLE IF EXISTS ONLY public.generation_attempt DROP CONSTRAINT IF EXISTS "generation_attempt_jobId_fkey";
ALTER TABLE IF EXISTS ONLY public.competency DROP CONSTRAINT IF EXISTS "competency_parentId_fkey";
ALTER TABLE IF EXISTS ONLY public.basis_ref DROP CONSTRAINT IF EXISTS "basis_ref_examConfigId_fkey";
ALTER TABLE IF EXISTS ONLY public.answer_sheet DROP CONSTRAINT IF EXISTS "answer_sheet_sessionId_fkey";
ALTER TABLE IF EXISTS ONLY public.answer_sheet DROP CONSTRAINT IF EXISTS "answer_sheet_questionId_fkey";
DROP TRIGGER IF EXISTS validation_record_append_only ON public.validation_record;
DROP TRIGGER IF EXISTS thresholds_guard ON public.thresholds;
DROP TRIGGER IF EXISTS session_transition_guard ON public.session;
DROP TRIGGER IF EXISTS session_snapshot_no_update ON public.session_snapshot;
DROP TRIGGER IF EXISTS session_snapshot_no_truncate ON public.session_snapshot;
DROP TRIGGER IF EXISTS session_no_truncate ON public.session;
DROP TRIGGER IF EXISTS session_deletion_append_only ON public.session_deletion;
DROP TRIGGER IF EXISTS score_result_no_update ON public.score_result;
DROP TRIGGER IF EXISTS score_result_no_truncate ON public.score_result;
DROP TRIGGER IF EXISTS question_version_append_only ON public.question_version;
DROP TRIGGER IF EXISTS question_review_append_only ON public.question_review;
DROP TRIGGER IF EXISTS question_report_no_truncate ON public.question_report;
DROP TRIGGER IF EXISTS question_report_guard ON public.question_report;
DROP TRIGGER IF EXISTS provisional_approval_append_only ON public.provisional_approval;
DROP TRIGGER IF EXISTS provider_delete_guard ON public.provider;
DROP TRIGGER IF EXISTS package_version_append_only ON public.package_version;
DROP TRIGGER IF EXISTS material_version_append_only ON public.material_version;
DROP TRIGGER IF EXISTS answer_sheet_no_truncate ON public.answer_sheet;
DROP TRIGGER IF EXISTS answer_sheet_guard ON public.answer_sheet;
DROP INDEX IF EXISTS public."session_submitted_startedAt_idx";
DROP INDEX IF EXISTS public."session_startedAt_idx";
DROP INDEX IF EXISTS public."session_participantId_startedAt_idx";
DROP INDEX IF EXISTS public."session_packageId_idx";
DROP INDEX IF EXISTS public."session_examConfigId_idx";
DROP INDEX IF EXISTS public."question_report_open_questionId_idx";
DROP INDEX IF EXISTS public."question_competencyId_idx";
DROP INDEX IF EXISTS public.question_active_dynamic_test_id_idx;
DROP INDEX IF EXISTS public."provisional_approval_configId_configVersion_idx";
DROP INDEX IF EXISTS public."owner_session_expiresAt_idx";
DROP INDEX IF EXISTS public."notification_unread_createdAt_idx";
DROP INDEX IF EXISTS public."notification_type_entityId_key";
DROP INDEX IF EXISTS public.generation_job_status_id_idx;
DROP INDEX IF EXISTS public."generation_job_providerId_idx";
DROP INDEX IF EXISTS public."generation_job_createdAt_idx";
DROP INDEX IF EXISTS public."generation_attempt_jobId_slotIndex_attemptNo_kind_key";
DROP INDEX IF EXISTS public."answer_sheet_questionId_idx";
ALTER TABLE IF EXISTS ONLY public.validation_record DROP CONSTRAINT IF EXISTS validation_record_pkey;
ALTER TABLE IF EXISTS ONLY public.thresholds DROP CONSTRAINT IF EXISTS thresholds_pkey;
ALTER TABLE IF EXISTS ONLY public.session_snapshot DROP CONSTRAINT IF EXISTS session_snapshot_pkey;
ALTER TABLE IF EXISTS ONLY public.session DROP CONSTRAINT IF EXISTS session_pkey;
ALTER TABLE IF EXISTS ONLY public.session_deletion DROP CONSTRAINT IF EXISTS session_deletion_pkey;
ALTER TABLE IF EXISTS ONLY public.secret_ref DROP CONSTRAINT IF EXISTS secret_ref_pkey;
ALTER TABLE IF EXISTS ONLY public.score_result DROP CONSTRAINT IF EXISTS score_result_pkey;
ALTER TABLE IF EXISTS ONLY public.question_version DROP CONSTRAINT IF EXISTS question_version_pkey;
ALTER TABLE IF EXISTS ONLY public.question_review DROP CONSTRAINT IF EXISTS question_review_pkey;
ALTER TABLE IF EXISTS ONLY public.question_report DROP CONSTRAINT IF EXISTS question_report_pkey;
ALTER TABLE IF EXISTS ONLY public.question DROP CONSTRAINT IF EXISTS question_pkey;
ALTER TABLE IF EXISTS ONLY public.provisional_approval DROP CONSTRAINT IF EXISTS provisional_approval_pkey;
ALTER TABLE IF EXISTS ONLY public.provider DROP CONSTRAINT IF EXISTS provider_pkey;
ALTER TABLE IF EXISTS ONLY public.participant DROP CONSTRAINT IF EXISTS "participant_tokenHash_key";
ALTER TABLE IF EXISTS ONLY public.participant DROP CONSTRAINT IF EXISTS participant_pkey;
ALTER TABLE IF EXISTS ONLY public.package_version DROP CONSTRAINT IF EXISTS package_version_pkey;
ALTER TABLE IF EXISTS ONLY public.package DROP CONSTRAINT IF EXISTS package_pkey;
ALTER TABLE IF EXISTS ONLY public.owner_session DROP CONSTRAINT IF EXISTS owner_session_pkey;
ALTER TABLE IF EXISTS ONLY public.owner_credential DROP CONSTRAINT IF EXISTS owner_credential_pkey;
ALTER TABLE IF EXISTS ONLY public.observed_question_history DROP CONSTRAINT IF EXISTS observed_question_history_pkey;
ALTER TABLE IF EXISTS ONLY public.notification DROP CONSTRAINT IF EXISTS notification_pkey;
ALTER TABLE IF EXISTS ONLY public.material_version DROP CONSTRAINT IF EXISTS material_version_pkey;
ALTER TABLE IF EXISTS ONLY public.material DROP CONSTRAINT IF EXISTS material_pkey;
ALTER TABLE IF EXISTS ONLY public.generation_job DROP CONSTRAINT IF EXISTS generation_job_pkey;
ALTER TABLE IF EXISTS ONLY public.generation_batch DROP CONSTRAINT IF EXISTS generation_batch_pkey;
ALTER TABLE IF EXISTS ONLY public.generation_attempt DROP CONSTRAINT IF EXISTS generation_attempt_pkey;
ALTER TABLE IF EXISTS ONLY public.exam_config DROP CONSTRAINT IF EXISTS exam_config_pkey;
ALTER TABLE IF EXISTS ONLY public.competency DROP CONSTRAINT IF EXISTS competency_pkey;
ALTER TABLE IF EXISTS ONLY public.basis_ref DROP CONSTRAINT IF EXISTS basis_ref_pkey;
ALTER TABLE IF EXISTS ONLY public.backup_record DROP CONSTRAINT IF EXISTS backup_record_pkey;
ALTER TABLE IF EXISTS ONLY public.answer_sheet DROP CONSTRAINT IF EXISTS answer_sheet_pkey;
ALTER TABLE IF EXISTS ONLY public.ai_routing DROP CONSTRAINT IF EXISTS ai_routing_pkey;
ALTER TABLE IF EXISTS ONLY public._prisma_migrations DROP CONSTRAINT IF EXISTS _prisma_migrations_pkey;
DROP TABLE IF EXISTS public.validation_record;
DROP TABLE IF EXISTS public.thresholds;
DROP TABLE IF EXISTS public.session_snapshot;
DROP TABLE IF EXISTS public.session_deletion;
DROP TABLE IF EXISTS public.session;
DROP TABLE IF EXISTS public.secret_ref;
DROP TABLE IF EXISTS public.score_result;
DROP TABLE IF EXISTS public.question_version;
DROP TABLE IF EXISTS public.question_review;
DROP TABLE IF EXISTS public.question_report;
DROP TABLE IF EXISTS public.question;
DROP TABLE IF EXISTS public.provisional_approval;
DROP TABLE IF EXISTS public.provider;
DROP TABLE IF EXISTS public.participant;
DROP TABLE IF EXISTS public.package_version;
DROP TABLE IF EXISTS public.package;
DROP TABLE IF EXISTS public.owner_session;
DROP TABLE IF EXISTS public.owner_credential;
DROP TABLE IF EXISTS public.observed_question_history;
DROP TABLE IF EXISTS public.notification;
DROP TABLE IF EXISTS public.material_version;
DROP TABLE IF EXISTS public.material;
DROP TABLE IF EXISTS public.generation_job;
DROP TABLE IF EXISTS public.generation_batch;
DROP TABLE IF EXISTS public.generation_attempt;
DROP TABLE IF EXISTS public.exam_config;
DROP TABLE IF EXISTS public.competency;
DROP TABLE IF EXISTS public.basis_ref;
DROP TABLE IF EXISTS public.backup_record;
DROP TABLE IF EXISTS public.answer_sheet;
DROP TABLE IF EXISTS public.ai_routing;
DROP TABLE IF EXISTS public._prisma_migrations;
DROP FUNCTION IF EXISTS tryoutsim.delete_session(p_session_id text);
DROP FUNCTION IF EXISTS tryoutsim.add_session_verdict(p_session_id text, p_verdict jsonb, p_approval jsonb, p_withheld jsonb);
DROP FUNCTION IF EXISTS public.tryoutsim_thresholds_guard();
DROP FUNCTION IF EXISTS public.tryoutsim_session_transition_guard();
DROP FUNCTION IF EXISTS public.tryoutsim_score_result_guard();
DROP FUNCTION IF EXISTS public.tryoutsim_raise_append_only();
DROP FUNCTION IF EXISTS public.tryoutsim_question_report_guard();
DROP FUNCTION IF EXISTS public.tryoutsim_provider_guard();
DROP FUNCTION IF EXISTS public.tryoutsim_forbid_update();
DROP FUNCTION IF EXISTS public.tryoutsim_answer_sheet_guard();
DROP SCHEMA IF EXISTS tryoutsim;
--
-- Name: tryoutsim; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA tryoutsim;


--
-- Name: tryoutsim_answer_sheet_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_answer_sheet_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE parent_status text;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'answer_sheet cannot be truncated' USING ERRCODE = '23001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- Only the delete function may remove answers; it deletes after removing the
    -- session's snapshot, and it deletes every answer of a session at once.
    RETURN OLD;
  END IF;
  SELECT "status" INTO parent_status FROM public."session" WHERE "id" = NEW."sessionId";
  IF parent_status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'answer_sheet is frozen: session is %', coalesce(parent_status, 'absent')
      USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: tryoutsim_forbid_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_forbid_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable (%).', TG_TABLE_NAME, TG_OP USING ERRCODE = '23001';
END $$;


--
-- Name: tryoutsim_provider_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_provider_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE active_jobs int;
BEGIN
  SELECT count(*) INTO active_jobs
    FROM public."generation_job"
   WHERE "providerId" = OLD."id" AND "status" IN ('queued', 'running');
  IF active_jobs > 0 THEN
    RAISE EXCEPTION 'provider % has % active generation job(s)', OLD."id", active_jobs
      USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END $$;


--
-- Name: tryoutsim_question_report_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_question_report_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'question_report is append-only (%)', TG_OP USING ERRCODE = '23001';
  END IF;
  IF OLD."resolution" IS NOT NULL THEN
    RAISE EXCEPTION 'a resolved question_report cannot be updated' USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: tryoutsim_raise_append_only(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_raise_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (%).', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '23001';
END $$;


--
-- Name: tryoutsim_score_result_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_score_result_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD."verdictJson" IS NULL
     AND NEW."verdictJson" IS NOT NULL
     AND (to_jsonb(NEW) - ARRAY['verdictJson', 'approvalJson', 'verdictWithheldJson'])
       = (to_jsonb(OLD) - ARRAY['verdictJson', 'approvalJson', 'verdictWithheldJson']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'score_result rows are immutable (%).', TG_OP USING ERRCODE = '23001';
END $$;


--
-- Name: tryoutsim_session_transition_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_session_transition_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'session rows are deleted only through tryoutsim.delete_session (TRUNCATE)'
      USING ERRCODE = '23001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- The app role holds no DELETE privilege here. The only role that can reach
    -- this branch is the delete function's owner (tryoutsim_migrator) or a
    -- superuser, and the function is the only object that deletes a session.
    RETURN OLD;
  END IF;
  IF OLD."submittedAt" IS NOT NULL AND NEW."submittedAt" IS NULL THEN
    RAISE EXCEPTION 'submittedAt cannot be cleared' USING ERRCODE = '23001';
  END IF;
  IF OLD."status" IN ('submitted', 'blocked') AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'session status % is terminal', OLD."status" USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: tryoutsim_thresholds_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tryoutsim_thresholds_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE cfg_state text;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'thresholds cannot be truncated' USING ERRCODE = '23001';
  END IF;
  SELECT "state" INTO cfg_state FROM public."exam_config" WHERE "id" = OLD."examConfigId";
  IF cfg_state = 'historical' THEN
    RAISE EXCEPTION 'thresholds of a historical config are frozen (%)', TG_OP USING ERRCODE = '23001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;


--
-- Name: add_session_verdict(text, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: tryoutsim; Owner: -
--

CREATE FUNCTION tryoutsim.add_session_verdict(p_session_id text, p_verdict jsonb, p_approval jsonb, p_withheld jsonb) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  UPDATE public."score_result"
     SET "verdictJson" = p_verdict::text,
         "approvalJson" = p_approval::text,
         "verdictWithheldJson" = p_withheld::text
   WHERE "sessionId" = p_session_id AND "verdictJson" IS NULL;
  RETURN FOUND;
END $$;


--
-- Name: delete_session(text); Type: FUNCTION; Schema: tryoutsim; Owner: -
--

CREATE FUNCTION tryoutsim.delete_session(p_session_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  s public."session"%ROWTYPE;
  answer_count int;
BEGIN
  SELECT * INTO s FROM public."session" WHERE "id" = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT count(*) INTO answer_count FROM public."answer_sheet" WHERE "sessionId" = p_session_id;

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

  RETURN true;
END $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: _prisma_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public._prisma_migrations (
    id character varying(36) NOT NULL,
    checksum character varying(64) NOT NULL,
    finished_at timestamp with time zone,
    migration_name character varying(255) NOT NULL,
    logs text,
    rolled_back_at timestamp with time zone,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    applied_steps_count integer DEFAULT 0 NOT NULL
);


--
-- Name: ai_routing; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_routing (
    id text NOT NULL,
    "defaultProviderId" text,
    "defaultModel" text,
    "perTaskJson" text NOT NULL
);


--
-- Name: answer_sheet; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.answer_sheet (
    "sessionId" text NOT NULL COLLATE pg_catalog."C",
    "questionId" text NOT NULL COLLATE pg_catalog."C",
    "selectedOption" text,
    "answerTimestampMs" integer NOT NULL,
    "elapsedActiveMs" integer NOT NULL,
    flagged integer NOT NULL,
    CONSTRAINT answer_sheet_bounds_check CHECK ((("answerTimestampMs" >= 0) AND ("elapsedActiveMs" >= 0))),
    CONSTRAINT answer_sheet_flagged_check CHECK ((flagged = ANY (ARRAY[0, 1])))
);


--
-- Name: backup_record; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.backup_record (
    id text NOT NULL COLLATE pg_catalog."C",
    mode text NOT NULL,
    "startedAt" text NOT NULL,
    "finishedAt" text NOT NULL,
    status text NOT NULL,
    "filePath" text,
    "fileSizeBytes" integer,
    "failureReason" text,
    "schemaVersion" integer NOT NULL,
    CONSTRAINT backup_record_bounds_check CHECK ((("fileSizeBytes" IS NULL) OR ("fileSizeBytes" >= 0))),
    CONSTRAINT backup_record_failed_nulls_check CHECK (((status <> 'failed'::text) OR (("filePath" IS NULL) AND ("fileSizeBytes" IS NULL)))),
    CONSTRAINT backup_record_mode_check CHECK ((mode = ANY (ARRAY['automatic'::text, 'manual'::text]))),
    CONSTRAINT backup_record_status_check CHECK ((status = ANY (ARRAY['succeeded'::text, 'failed'::text]))),
    CONSTRAINT backup_record_succeeded_has_file_check CHECK (((status <> 'succeeded'::text) OR ("filePath" IS NOT NULL)))
);


--
-- Name: basis_ref; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.basis_ref (
    id text NOT NULL COLLATE pg_catalog."C",
    "examConfigId" text NOT NULL COLLATE pg_catalog."C",
    tier text NOT NULL,
    pathway text NOT NULL,
    title text NOT NULL,
    source text NOT NULL,
    url text NOT NULL,
    "accessedAt" text NOT NULL,
    CONSTRAINT basis_ref_pathway_check CHECK ((pathway = 'CPNS'::text)),
    CONSTRAINT basis_ref_tier_check CHECK ((tier = ANY (ARRAY['VERIFIED-2026'::text, 'VERIFIED-CURRENT'::text, 'HISTORICAL'::text, 'VERIFIED-ABSENCE'::text, 'UNVERIFIED'::text, 'EVIDENCE-BACKED-NOT-CPNS-2026'::text])))
);


--
-- Name: competency; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.competency (
    id text NOT NULL COLLATE pg_catalog."C",
    "parentId" text COLLATE pg_catalog."C",
    test text NOT NULL,
    label text NOT NULL,
    goal text NOT NULL,
    tier text NOT NULL,
    CONSTRAINT competency_parent_not_self_check CHECK ((("parentId" IS NULL) OR ("parentId" <> id))),
    CONSTRAINT competency_tier_check CHECK ((tier = ANY (ARRAY['EVIDENCE-BACKED-NOT-CPNS-2026'::text, 'UNVERIFIED'::text, 'DEPRECATED'::text])))
);


--
-- Name: exam_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exam_config (
    id text NOT NULL COLLATE pg_catalog."C",
    pathway text NOT NULL,
    "examYear" integer NOT NULL,
    state text NOT NULL,
    "dataProvenance" text NOT NULL,
    "durationMinutes" integer,
    "itemCount" integer NOT NULL,
    "twkCount" integer NOT NULL,
    "tiuCount" integer NOT NULL,
    "tkpCount" integer NOT NULL,
    "twkWeight" integer NOT NULL,
    "tiuWeight" integer NOT NULL,
    "tkpWeightMin" integer NOT NULL,
    "tkpWeightMax" integer NOT NULL,
    "maxScore" integer NOT NULL,
    notice text NOT NULL,
    "scoringVersion" integer NOT NULL,
    "configVersion" integer NOT NULL,
    "regulatoryBasisHash" text NOT NULL,
    CONSTRAINT exam_config_bounds_check CHECK (((("durationMinutes" IS NULL) OR ("durationMinutes" > 0)) AND ("maxScore" > 0))),
    CONSTRAINT exam_config_counts_check CHECK ((("itemCount" = (("twkCount" + "tiuCount") + "tkpCount")) AND ("itemCount" >= 0) AND ("twkCount" >= 0) AND ("tiuCount" >= 0) AND ("tkpCount" >= 0))),
    CONSTRAINT exam_config_data_provenance_check CHECK (("dataProvenance" = ANY (ARRAY['seed'::text, 'legacy'::text]))),
    CONSTRAINT exam_config_pathway_check CHECK ((pathway = 'CPNS'::text)),
    CONSTRAINT exam_config_state_check CHECK ((state = ANY (ARRAY['official_verified'::text, 'historical'::text, 'provisional'::text]))),
    CONSTRAINT exam_config_tkp_weights_check CHECK (((("tkpWeightMin" >= 1) AND ("tkpWeightMin" <= 5)) AND ("tkpWeightMin" <= "tkpWeightMax"))),
    CONSTRAINT exam_config_versions_check CHECK ((("scoringVersion" > 0) AND ("configVersion" > 0))),
    CONSTRAINT exam_config_weights_check CHECK ((("twkWeight" = ANY (ARRAY[0, 5])) AND ("tiuWeight" = ANY (ARRAY[0, 5]))))
);


--
-- Name: generation_attempt; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.generation_attempt (
    id text NOT NULL COLLATE pg_catalog."C",
    "jobId" text NOT NULL COLLATE pg_catalog."C",
    "slotIndex" integer NOT NULL,
    "attemptNo" integer NOT NULL,
    kind text NOT NULL,
    agent text NOT NULL,
    "competencyId" text NOT NULL COLLATE pg_catalog."C",
    difficulty text NOT NULL,
    decision text,
    "candidateJson" text,
    "reviewJson" text,
    "rawResponseRef" text,
    "reviewerRawRef" text,
    "solverRawRef" text,
    "auditorRawRef" text,
    "generatorPromptVersion" text,
    "reviewerPromptVersion" text,
    "modelId" text,
    "questionId" text COLLATE pg_catalog."C",
    "replacesSlotIndex" integer,
    "failureCategory" text,
    "createdAt" text NOT NULL,
    CONSTRAINT generation_attempt_agent_check CHECK ((agent = ANY (ARRAY['A'::text, 'B'::text]))),
    CONSTRAINT generation_attempt_attempt_no_check CHECK ((("attemptNo" >= 1) AND ("attemptNo" <= 4))),
    CONSTRAINT generation_attempt_decision_check CHECK (((decision IS NULL) OR (decision = ANY (ARRAY['pass'::text, 'reject'::text])))),
    CONSTRAINT generation_attempt_difficulty_check CHECK ((difficulty = ANY (ARRAY['easy'::text, 'medium'::text, 'hard'::text]))),
    CONSTRAINT generation_attempt_kind_check CHECK ((kind = ANY (ARRAY['generated'::text, 'reviewed'::text, 'technical_reject'::text, 'duplicate'::text, 'failed'::text, 'stored'::text]))),
    CONSTRAINT generation_attempt_replaces_slot_index_check CHECK ((("replacesSlotIndex" IS NULL) OR ("replacesSlotIndex" >= 0))),
    CONSTRAINT generation_attempt_slot_index_check CHECK (("slotIndex" >= 0))
);


--
-- Name: generation_batch; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.generation_batch (
    id text NOT NULL COLLATE pg_catalog."C",
    "jobId" text NOT NULL COLLATE pg_catalog."C",
    status text NOT NULL,
    "failureCategory" text,
    "rawResponseRef" text,
    "draftQuestionIds" text NOT NULL,
    CONSTRAINT generation_batch_status_check CHECK ((status = ANY (ARRAY['completed'::text, 'failed'::text, 'interrupted'::text])))
);


--
-- Name: generation_job; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.generation_job (
    id text NOT NULL COLLATE pg_catalog."C",
    "competencyIdsJson" text NOT NULL,
    count integer NOT NULL,
    status text NOT NULL,
    "providerId" text NOT NULL COLLATE pg_catalog."C",
    "taskModel" text NOT NULL,
    "promptVersion" text NOT NULL,
    "producedCount" integer NOT NULL,
    "quarantinedCount" integer NOT NULL,
    partial integer NOT NULL,
    "difficultyPlanJson" text,
    "workflowVersion" text DEFAULT 'legacy'::text NOT NULL,
    "createdAt" text NOT NULL,
    CONSTRAINT generation_job_counts_check CHECK (((count >= 1) AND ("producedCount" >= 0) AND ("quarantinedCount" >= 0) AND (partial = ANY (ARRAY[0, 1])))),
    CONSTRAINT generation_job_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'completed'::text, 'failed'::text, 'interrupted'::text]))),
    CONSTRAINT generation_job_workflow_version_check CHECK (("workflowVersion" = ANY (ARRAY['legacy'::text, 'reviewed_v1'::text])))
);


--
-- Name: material; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.material (
    id text NOT NULL COLLATE pg_catalog."C",
    title text NOT NULL,
    "contentType" text NOT NULL,
    "scopeJson" text NOT NULL,
    status text NOT NULL,
    "provenanceJson" text NOT NULL,
    version integer NOT NULL,
    "sourcesJson" text NOT NULL,
    "approvalVersion" integer,
    "approvedAt" text,
    CONSTRAINT material_approval_pairing_check CHECK ((("approvalVersion" IS NULL) = ("approvedAt" IS NULL))),
    CONSTRAINT material_approved_requires_approval_check CHECK (((status <> 'approved'::text) OR (("approvalVersion" IS NOT NULL) AND ("approvedAt" IS NOT NULL)))),
    CONSTRAINT material_content_type_check CHECK (("contentType" = ANY (ARRAY['conceptual'::text, 'strategy'::text, 'factual'::text, 'legal'::text, 'historical'::text, 'policy'::text]))),
    CONSTRAINT material_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'approved'::text, 'retired'::text]))),
    CONSTRAINT material_version_check CHECK ((version > 0))
);


--
-- Name: material_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.material_version (
    "materialId" text NOT NULL COLLATE pg_catalog."C",
    version integer NOT NULL,
    "bodyJson" text NOT NULL,
    CONSTRAINT material_version_version_check CHECK ((version > 0))
);


--
-- Name: notification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification (
    id text NOT NULL COLLATE pg_catalog."C",
    type text NOT NULL,
    severity text NOT NULL,
    "titleKey" text NOT NULL,
    "paramsJson" text NOT NULL,
    "linkJson" text,
    "entityId" text NOT NULL,
    "createdAt" text NOT NULL,
    "readAt" text,
    "dismissedAt" text,
    CONSTRAINT notification_severity_check CHECK ((severity = ANY (ARRAY['info'::text, 'action'::text, 'warning'::text, 'error'::text])))
);


--
-- Name: observed_question_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.observed_question_history (
    "questionId" text NOT NULL COLLATE pg_catalog."C",
    "lastAnsweredAt" text,
    "answerCount" integer NOT NULL,
    CONSTRAINT observed_question_history_count_check CHECK (("answerCount" >= 0))
);


--
-- Name: owner_credential; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.owner_credential (
    id text NOT NULL COLLATE pg_catalog."C",
    "passwordHash" text NOT NULL,
    "createdAt" text NOT NULL,
    "updatedAt" text NOT NULL,
    CONSTRAINT owner_credential_single_check CHECK ((id = 'owner'::text))
);


--
-- Name: owner_session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.owner_session (
    "tokenHash" text NOT NULL COLLATE pg_catalog."C",
    "ownerId" text NOT NULL COLLATE pg_catalog."C",
    "createdAt" text NOT NULL,
    "expiresAt" text NOT NULL
);


--
-- Name: package; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package (
    id text NOT NULL COLLATE pg_catalog."C",
    mode text NOT NULL,
    source text NOT NULL,
    "retiredAt" text,
    CONSTRAINT package_mode_check CHECK ((mode = ANY (ARRAY['tryout'::text, 'latihan'::text]))),
    CONSTRAINT package_source_check CHECK ((source = ANY (ARRAY['builtin'::text, 'dynamic'::text, 'custom'::text])))
);


--
-- Name: package_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_version (
    "packageId" text NOT NULL COLLATE pg_catalog."C",
    version integer NOT NULL,
    "definitionJson" text NOT NULL,
    "titleId" text NOT NULL,
    "createdAt" text NOT NULL,
    "examConfigId" text,
    "examConfigVersion" integer,
    CONSTRAINT package_version_version_check CHECK ((version > 0))
);


--
-- Name: participant; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.participant (
    id text NOT NULL COLLATE pg_catalog."C",
    "tokenHash" text NOT NULL COLLATE pg_catalog."C",
    "createdAt" text NOT NULL,
    "lastSeenAt" text NOT NULL
);


--
-- Name: provider; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider (
    id text NOT NULL COLLATE pg_catalog."C",
    "providerId" text NOT NULL,
    "defaultModel" text NOT NULL,
    "headersJson" text NOT NULL,
    "extraParamsJson" text NOT NULL,
    "baseUrl" text NOT NULL,
    preset text NOT NULL,
    "timeoutMs" integer NOT NULL,
    "capabilityFlagsJson" text NOT NULL,
    "testedAt" text,
    "modelCacheJson" text,
    CONSTRAINT provider_preset_check CHECK ((preset = ANY (ARRAY['openrouter'::text, 'openai_compatible'::text, 'ollama'::text, 'custom'::text]))),
    CONSTRAINT provider_timeout_check CHECK (("timeoutMs" > 0))
);


--
-- Name: provisional_approval; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provisional_approval (
    id text NOT NULL COLLATE pg_catalog."C",
    "configId" text NOT NULL COLLATE pg_catalog."C",
    "configVersion" integer NOT NULL,
    "scoringVersion" integer NOT NULL,
    "regulatoryBasisHash" text NOT NULL,
    "approvedByUserAt" text NOT NULL,
    "approvedBy" text NOT NULL,
    "acknowledgedWarningsJson" text NOT NULL,
    CONSTRAINT provisional_approval_versions_check CHECK ((("scoringVersion" > 0) AND ("configVersion" > 0)))
);


--
-- Name: question; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.question (
    id text NOT NULL COLLATE pg_catalog."C",
    test text NOT NULL,
    "competencyId" text NOT NULL COLLATE pg_catalog."C",
    stimulus text NOT NULL,
    stem text NOT NULL,
    "optionsJson" text NOT NULL,
    "answerKeyJson" text NOT NULL,
    explanation text NOT NULL,
    "difficultyAiInitial" text NOT NULL,
    "empiricalDifficultyJson" text,
    lifecycle text NOT NULL,
    "dynamicEligible" integer NOT NULL,
    "answerKeyValidatedAt" text,
    "quarantinedReason" text,
    "provenanceJson" text NOT NULL,
    "contentHash" text NOT NULL,
    "taxonomyVersion" text NOT NULL,
    "contentVersion" integer NOT NULL,
    "assetJson" text,
    CONSTRAINT question_content_version_check CHECK (("contentVersion" > 0)),
    CONSTRAINT question_difficulty_initial_check CHECK (("difficultyAiInitial" = ANY (ARRAY['easy'::text, 'medium'::text, 'hard'::text]))),
    CONSTRAINT question_dynamic_eligible_check CHECK (("dynamicEligible" = ANY (ARRAY[0, 1]))),
    CONSTRAINT question_lifecycle_check CHECK ((lifecycle = ANY (ARRAY['draft'::text, 'ai_validated'::text, 'human_reviewed'::text, 'active'::text, 'quarantined'::text, 'rejected'::text, 'archived'::text]))),
    CONSTRAINT question_quarantined_reason_check CHECK (((lifecycle <> 'quarantined'::text) OR (("quarantinedReason" IS NOT NULL) AND (length("quarantinedReason") > 0)))),
    CONSTRAINT question_test_check CHECK ((test = ANY (ARRAY['TWK'::text, 'TIU'::text, 'TKP'::text])))
);


--
-- Name: question_report; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.question_report (
    id text NOT NULL COLLATE pg_catalog."C",
    "questionId" text NOT NULL COLLATE pg_catalog."C",
    "contentVersion" integer NOT NULL,
    "reportedAt" text NOT NULL,
    severity text NOT NULL,
    category text NOT NULL,
    note text,
    resolution text,
    "resolvedAt" text,
    CONSTRAINT question_report_category_check CHECK ((category = ANY (ARRAY['wrong_key'::text, 'ambiguous'::text, 'typo'::text, 'explanation_unclear'::text, 'other'::text]))),
    CONSTRAINT question_report_resolution_check CHECK (((resolution IS NULL) OR (resolution = ANY (ARRAY['repaired'::text, 'withdrawn'::text, 'rejected'::text])))),
    CONSTRAINT question_report_resolved_pairing_check CHECK (((resolution IS NULL) = ("resolvedAt" IS NULL))),
    CONSTRAINT question_report_severity_check CHECK ((severity = ANY (ARRAY['critical'::text, 'non_critical'::text])))
);


--
-- Name: question_review; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.question_review (
    id text NOT NULL COLLATE pg_catalog."C",
    "questionId" text NOT NULL COLLATE pg_catalog."C",
    reviewer text NOT NULL,
    "reviewedAt" text NOT NULL,
    decision text NOT NULL,
    activity text NOT NULL,
    "editsJson" text,
    "answerKeyValidatedBy" text,
    "answerKeyValidatedAt" text,
    notes text,
    CONSTRAINT question_review_activity_check CHECK ((activity = ANY (ARRAY['content'::text, 'batch_decision'::text, 'sample_review'::text, 'report_triage'::text, 'repair'::text]))),
    CONSTRAINT question_review_decision_check CHECK ((decision = ANY (ARRAY['accepted'::text, 'edited'::text, 'rejected'::text, 'reported'::text, 'repaired'::text, 'withdrawn'::text])))
);


--
-- Name: question_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.question_version (
    "questionId" text NOT NULL COLLATE pg_catalog."C",
    "contentVersion" integer NOT NULL,
    "contentHash" text NOT NULL,
    stem text NOT NULL,
    "optionsJson" text NOT NULL,
    "answerKeyJson" text NOT NULL,
    explanation text NOT NULL,
    "createdAt" text NOT NULL,
    "assetJson" text
);


--
-- Name: score_result; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.score_result (
    "sessionId" text NOT NULL COLLATE pg_catalog."C",
    "snapshotVersion" text NOT NULL,
    "totalJson" text NOT NULL,
    "byTestJson" text NOT NULL,
    "byCompetencyJson" text NOT NULL,
    "byQuestionJson" text NOT NULL,
    "thresholdsJson" text NOT NULL,
    "verdictJson" text,
    "approvalJson" text,
    "blockedErrorCode" text,
    "verdictWithheldJson" text,
    "timingJson" text NOT NULL,
    "scoredAt" text NOT NULL,
    CONSTRAINT score_result_blocked_code_check CHECK ((("blockedErrorCode" IS NULL) OR ("blockedErrorCode" = ANY (ARRAY['PF_ROSTER_INVALID'::text, 'PF_CONFIG_INVALID'::text, 'PF_BASIS_MISMATCH'::text, 'PF_SCORE_CEILING'::text, 'SC_PURITY'::text]))))
);


--
-- Name: secret_ref; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.secret_ref (
    "providerId" text NOT NULL COLLATE pg_catalog."C",
    "keyLast4" text NOT NULL,
    "hasKey" integer NOT NULL,
    "storeEntryName" text NOT NULL,
    "storeKind" text NOT NULL,
    CONSTRAINT secret_ref_has_key_check CHECK (("hasKey" = ANY (ARRAY[0, 1]))),
    CONSTRAINT secret_ref_store_kind_check CHECK (("storeKind" = ANY (ARRAY['windows_credential_manager'::text, 'macos_keychain'::text, 'secret_service'::text])))
);


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    id text NOT NULL COLLATE pg_catalog."C",
    "examConfigId" text NOT NULL COLLATE pg_catalog."C",
    "configVersion" integer NOT NULL,
    "scoringVersion" integer NOT NULL,
    mode text NOT NULL,
    "packageId" text NOT NULL COLLATE pg_catalog."C",
    "packageVersion" integer NOT NULL,
    "rosterJson" text NOT NULL,
    status text NOT NULL,
    "activeMs" integer NOT NULL,
    "runningSince" text,
    "durationMs" integer,
    "startedAt" text NOT NULL,
    "submittedAt" text,
    "participantId" text,
    CONSTRAINT session_bounds_check CHECK ((("activeMs" >= 0) AND (("durationMs" IS NULL) OR ("durationMs" > 0)) AND ("configVersion" > 0) AND ("scoringVersion" > 0))),
    CONSTRAINT session_mode_check CHECK ((mode = ANY (ARRAY['tryout'::text, 'latihan'::text]))),
    CONSTRAINT session_status_check CHECK ((status = ANY (ARRAY['open'::text, 'submitted'::text, 'blocked'::text]))),
    CONSTRAINT session_submitted_at_check CHECK (((status = 'open'::text) OR ("submittedAt" IS NOT NULL)))
);


--
-- Name: session_deletion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_deletion (
    id text NOT NULL COLLATE pg_catalog."C",
    "sessionId" text NOT NULL COLLATE pg_catalog."C",
    mode text NOT NULL,
    "configId" text NOT NULL,
    "configVersion" integer NOT NULL,
    "startedAt" text NOT NULL,
    "finishedAt" text NOT NULL,
    "questionCount" integer NOT NULL,
    "deletedAt" text NOT NULL,
    "deletionKind" text NOT NULL,
    CONSTRAINT session_deletion_count_check CHECK (("questionCount" >= 0)),
    CONSTRAINT session_deletion_kind_check CHECK (("deletionKind" = 'user_delete'::text))
);


--
-- Name: session_snapshot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_snapshot (
    "sessionId" text NOT NULL COLLATE pg_catalog."C",
    "snapshotVersion" text NOT NULL,
    "questionsJson" text NOT NULL,
    "answerKeysJson" text NOT NULL,
    "configJson" text NOT NULL,
    "thresholdsJson" text NOT NULL,
    "approvalJson" text,
    "packageBindingJson" text NOT NULL,
    "timingJson" text NOT NULL,
    "rosterJson" text NOT NULL,
    "taxonomyVersion" text NOT NULL
);


--
-- Name: thresholds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.thresholds (
    "examConfigId" text NOT NULL COLLATE pg_catalog."C",
    mode text NOT NULL,
    twk integer,
    tiu integer,
    tkp integer,
    total integer,
    "sourceJson" text NOT NULL,
    CONSTRAINT thresholds_mode_check CHECK ((mode = ANY (ARRAY['per_subtest_and_total'::text, 'per_subtest_only'::text, 'total_only'::text, 'none'::text]))),
    CONSTRAINT thresholds_values_check CHECK ((((twk IS NULL) OR (twk >= 0)) AND ((tiu IS NULL) OR (tiu >= 0)) AND ((tkp IS NULL) OR (tkp >= 0)) AND ((total IS NULL) OR (total >= 0)) AND ((mode <> 'per_subtest_and_total'::text) OR ((twk IS NOT NULL) AND (tiu IS NOT NULL) AND (tkp IS NOT NULL) AND (total IS NOT NULL))) AND ((mode <> 'per_subtest_only'::text) OR ((twk IS NOT NULL) AND (tiu IS NOT NULL) AND (tkp IS NOT NULL) AND (total IS NULL))) AND ((mode <> 'total_only'::text) OR ((total IS NOT NULL) AND (twk IS NULL) AND (tiu IS NULL) AND (tkp IS NULL))) AND ((mode <> 'none'::text) OR ((twk IS NULL) AND (tiu IS NULL) AND (tkp IS NULL) AND (total IS NULL)))))
);


--
-- Name: validation_record; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.validation_record (
    id text NOT NULL COLLATE pg_catalog."C",
    "questionId" text NOT NULL COLLATE pg_catalog."C",
    "contentVersion" integer NOT NULL,
    "contentHash" text NOT NULL,
    result text NOT NULL,
    "layersJson" text NOT NULL,
    "validatorVersion" text NOT NULL,
    "validatedAt" text NOT NULL,
    CONSTRAINT validation_record_result_check CHECK ((result = ANY (ARRAY['pass'::text, 'fail'::text, 'flagged'::text])))
);


--
-- Data for Name: _prisma_migrations; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public._prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count) FROM stdin;
0d26d85c-d8ff-4f91-89c5-edaae99c8e1b	7aeebff18ffa4b1ea5cdfe8c8353815e9025fef4909ca2954158e189af3a3a61	2026-11-11 02:50:25.644708+07	20261110000000_baseline	\N	\N	2026-11-11 02:50:25.47642+07	1
cb8f86b3-6a02-411b-8b2e-00d674901959	ec54278b78dc154e7327228add9583310ce1c5c297c2b062bc4598a0f668d826	2026-12-26 02:08:34.169841+07	20261226000500_generation_quota	\N	\N	2026-12-26 02:08:34.126143+07	1
b810f2ce-4f41-468a-a965-72491a0a3c23	9498078b892cadae17a59dff7605e155215af7667ec6a18552444494827a485d	2026-11-11 02:50:25.789524+07	20261110000001_constraints_and_guards	\N	\N	2026-11-11 02:50:25.645565+07	1
ea9b96db-381f-498f-ac9a-02cc34c741df	c6cdf1a5d7eb4a420323e652d5864fc8bb3e22fcd5461fe546d419558948969d	2026-11-11 02:50:25.800399+07	20261110000002_verdict_update_and_package_pin	\N	\N	2026-11-11 02:50:25.790258+07	1
33035cb5-4560-4358-9b9e-806195785d0d	bd5c594e3370f507c861016684acd19682ca1ad1673c1f8e921a720620bf7574	2026-11-27 15:10:55.949349+07	20261113000000_provider_fk_restrict	\N	\N	2026-11-27 15:10:55.846107+07	1
111d8cea-bc76-402b-9182-c70816e21db9	76ec3f0848ebadd310b991d5f4d9167f920ee4a29d7b142a0ab26a88b72c50df	2026-11-27 15:10:56.009435+07	20261113000001_provider_delete_cascade	\N	\N	2026-11-27 15:10:55.950319+07	1
529f0803-88b4-4a99-8baf-059ea37d0bb6	5cacf39fb8acfc13b3f564d56d80ae05a8b4c3d84b15523b074aa7f84a6771fa	2026-11-27 15:10:56.011784+07	20261113000002_provider_guard_not_always	\N	\N	2026-11-27 15:10:56.010022+07	1
4c1b7d42-06a8-404a-9c23-a82d7b6f55f7	fe0944872439c350f66c8bf615dc4714f40047aa4f68866da36365344b122e8c	2026-12-26 00:41:38.458309+07	20261216000000_question_svg_assets	\N	\N	2026-12-26 00:41:38.414398+07	1
82129604-e2c2-40ca-8f74-9ffb994714eb	c10c82843023a5ba8a878f2417dff197f834431f5c60fa4f9ac94d0b9dbb8988	2026-12-26 00:41:38.886968+07	20261223000000_generation_review	\N	\N	2026-12-26 00:41:38.459734+07	1
36c9ac8c-d6cb-46a8-8099-62879be852f8	35988c264082cc8de6455eb102442d7a14b2b1a9ee8628f512fef5f0803fd658	2026-12-26 00:41:38.934975+07	20261223000001_generation_review_guards	\N	\N	2026-12-26 00:41:38.888482+07	1
16ec0459-49b7-441b-a99f-2e470a10f7b8	1156c35f93b4c66685bdb0ebb0c2e4b9139b5e6e145ed2292ba59313a99fa123	2026-12-26 00:46:04.875853+07	20261226000000_partial_indexes	\N	\N	2026-12-26 00:46:04.812459+07	1
9a8cf4cf-e9c4-4677-945d-8413a6d636f5	a0c56bb46d634bab47b2647fd37534fae642e66c4d4c6f18c2b16ae724ca09f9	2026-12-26 00:46:51.566615+07	20261226000100_foreign_key_indexes	\N	\N	2026-12-26 00:46:51.445017+07	1
4884850b-3d5b-4021-a86d-8ff4dbfca0a1	915144da37bf0a041d71b82855dcdc2dbcfc0f91ccd436773710c18ce5fa1224	2026-12-26 01:13:38.802306+07	20261226000200_owner_auth	\N	\N	2026-12-26 01:13:38.574444+07	1
d5363939-e50c-4bb1-8898-e2894d8a1402	1e0ad45ea0c7cd00818f59aa2cf9362f710d00145f6d0897fb2eca2b34da3d65	2026-12-26 01:56:32.694968+07	20261226000300_participant	\N	\N	2026-12-26 01:56:32.150086+07	1
\.


--
-- Data for Name: ai_routing; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.ai_routing (id, "defaultProviderId", "defaultModel", "perTaskJson") FROM stdin;
\.


--
-- Data for Name: answer_sheet; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.answer_sheet ("sessionId", "questionId", "selectedOption", "answerTimestampMs", "elapsedActiveMs", flagged) FROM stdin;
\.


--
-- Data for Name: backup_record; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.backup_record (id, mode, "startedAt", "finishedAt", status, "filePath", "fileSizeBytes", "failureReason", "schemaVersion") FROM stdin;
bkp_54efebd9-1c6c-44e2-8e2d-918b1e1c162f	manual	2026-12-26T01:06:55.685Z	2026-12-26T01:06:56.281Z	failed	\N	\N	archive verification failed: dump_incomplete	14
bkp_2f1abfa8-d5d9-4a18-8a57-8f865419aa1d	manual	2026-12-26T01:07:09.394Z	2026-12-26T01:07:09.710Z	failed	\N	\N	archive verification failed: dump_incomplete	14
bkp_9550efa6-f27a-4c84-ad65-893ab5c7a13f	manual	2026-12-26T01:07:28.015Z	2026-12-26T01:07:28.311Z	succeeded	..\\tmp-backups\\tryoutsim-20261226T010728Z-manual.sql	74227	\N	14
\.


--
-- Data for Name: basis_ref; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.basis_ref (id, "examConfigId", tier, pathway, title, source, url, "accessedAt") FROM stdin;
\.


--
-- Data for Name: competency; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.competency (id, "parentId", test, label, goal, tier) FROM stdin;
TWK.PANAMY3PRBO962O	\N	TWK	domain uji	uji	EVIDENCE-BACKED-NOT-CPNS-2026
TWK.ANAMY3PRBO962OFE3150	TWK.PANAMY3PRBO962O	TWK	uji	uji	EVIDENCE-BACKED-NOT-CPNS-2026
TWK.PANEMY3PRCXH62O	\N	TWK	domain	uji	EVIDENCE-BACKED-NOT-CPNS-2026
TWK.PANAMY3PRUSEF4S	\N	TWK	domain uji	uji	EVIDENCE-BACKED-NOT-CPNS-2026
TWK.PANEMY3PRW2YF4S	\N	TWK	domain	uji	EVIDENCE-BACKED-NOT-CPNS-2026
TWK.PANAMY3PSVHRA28	\N	TWK	domain uji	uji	EVIDENCE-BACKED-NOT-CPNS-2026
TWK.PANEMY3PSWSNA28	\N	TWK	domain	uji	EVIDENCE-BACKED-NOT-CPNS-2026
\.


--
-- Data for Name: exam_config; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.exam_config (id, pathway, "examYear", state, "dataProvenance", "durationMinutes", "itemCount", "twkCount", "tiuCount", "tkpCount", "twkWeight", "tiuWeight", "tkpWeightMin", "tkpWeightMax", "maxScore", notice, "scoringVersion", "configVersion", "regulatoryBasisHash") FROM stdin;
cfg-ANAMY3PRBO962O	CPNS	2026	provisional	seed	\N	5	5	0	0	5	5	1	5	25	UNV-01 uji	1	1	rh-ANAMY3PRBO962O
cfg-baseline-audit	CPNS	2026	provisional	seed	\N	1	1	0	0	5	5	1	5	5	uji	1	1	rh-baseline
\.


--
-- Data for Name: generation_attempt; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.generation_attempt (id, "jobId", "slotIndex", "attemptNo", kind, agent, "competencyId", difficulty, decision, "candidateJson", "reviewJson", "rawResponseRef", "reviewerRawRef", "solverRawRef", "auditorRawRef", "generatorPromptVersion", "reviewerPromptVersion", "modelId", "questionId", "replacesSlotIndex", "failureCategory", "createdAt") FROM stdin;
\.


--
-- Data for Name: generation_batch; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.generation_batch (id, "jobId", status, "failureCategory", "rawResponseRef", "draftQuestionIds") FROM stdin;
\.


--
-- Data for Name: generation_job; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.generation_job (id, "competencyIdsJson", count, status, "providerId", "taskModel", "promptVersion", "producedCount", "quarantinedCount", partial, "difficultyPlanJson", "workflowVersion", "createdAt") FROM stdin;
\.


--
-- Data for Name: material; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.material (id, title, "contentType", "scopeJson", status, "provenanceJson", version, "sourcesJson", "approvalVersion", "approvedAt") FROM stdin;
mat-d-ANEMY3PRCXH62O	m mat-d-ANEMY3PRCXH62O	conceptual	{"kind":"competency","competencyId":"TWK.ANEMY3PRCXH62O-a299cb64"}	draft	{"kind":"manual"}	1	[]	\N	\N
mat-a-ANEMY3PRCXH62O	m mat-a-ANEMY3PRCXH62O	conceptual	{"kind":"domain","competencyId":"TWK.PANEMY3PRCXH62O"}	approved	{"kind":"manual"}	2	[]	1	2026-12-26T01:01:14.989Z
mat-d-ANEMY3PRW2YF4S	m mat-d-ANEMY3PRW2YF4S	conceptual	{"kind":"competency","competencyId":"TWK.ANEMY3PRW2YF4S-1040bc03"}	draft	{"kind":"manual"}	1	[]	\N	\N
mat-a-ANEMY3PRW2YF4S	m mat-a-ANEMY3PRW2YF4S	conceptual	{"kind":"domain","competencyId":"TWK.PANEMY3PRW2YF4S"}	approved	{"kind":"manual"}	2	[]	1	2026-12-26T01:01:39.905Z
mat-d-ANEMY3PSWSNA28	m mat-d-ANEMY3PSWSNA28	conceptual	{"kind":"competency","competencyId":"TWK.ANEMY3PSWSNA28-3c710adb"}	draft	{"kind":"manual"}	1	[]	\N	\N
mat-a-ANEMY3PSWSNA28	m mat-a-ANEMY3PSWSNA28	conceptual	{"kind":"domain","competencyId":"TWK.PANEMY3PSWSNA28"}	approved	{"kind":"manual"}	2	[]	1	2026-12-26T01:02:27.488Z
\.


--
-- Data for Name: material_version; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.material_version ("materialId", version, "bodyJson") FROM stdin;
mat-d-ANEMY3PRCXH62O	1	{"body":"b"}
mat-a-ANEMY3PRCXH62O	1	{"body":"b"}
mat-d-ANEMY3PRW2YF4S	1	{"body":"b"}
mat-a-ANEMY3PRW2YF4S	1	{"body":"b"}
mat-d-ANEMY3PSWSNA28	1	{"body":"b"}
mat-a-ANEMY3PSWSNA28	1	{"body":"b"}
\.


--
-- Data for Name: notification; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.notification (id, type, severity, "titleKey", "paramsJson", "linkJson", "entityId", "createdAt", "readAt", "dismissedAt") FROM stdin;
6cedb3bc-0f4c-4fbe-aa0e-66d7de84e797	backup_failed	error	notif.backup_failed	{"reason":"archive verification failed: dump_incomplete"}	{"route":"/lainnya","entityId":"bkp_54efebd9-1c6c-44e2-8e2d-918b1e1c162f"}	bkp_54efebd9-1c6c-44e2-8e2d-918b1e1c162f	2026-12-26T01:06:56.399Z	\N	\N
d08afe36-00d2-428c-9ecf-f0da4c81a40d	backup_failed	error	notif.backup_failed	{"reason":"archive verification failed: dump_incomplete"}	{"route":"/lainnya","entityId":"bkp_2f1abfa8-d5d9-4a18-8a57-8f865419aa1d"}	bkp_2f1abfa8-d5d9-4a18-8a57-8f865419aa1d	2026-12-26T01:07:09.961Z	\N	\N
10acb3b2-9b2f-4207-a946-aa8c7327b789	backup_succeeded	info	notif.backup_succeeded	{"fileName":"tryoutsim-20261226T010728Z-manual.sql","fileSizeBytes":74227}	{"route":"/lainnya","entityId":"bkp_9550efa6-f27a-4c84-ad65-893ab5c7a13f"}	bkp_9550efa6-f27a-4c84-ad65-893ab5c7a13f	2026-12-26T01:07:28.451Z	\N	\N
\.


--
-- Data for Name: observed_question_history; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.observed_question_history ("questionId", "lastAnsweredAt", "answerCount") FROM stdin;
q-ANAMY3PRBO962O-0	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRBO962O-1	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRBO962O-2	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRBO962O-3	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRBO962O-4	2026-11-10T08:00:01.000Z	1
q-ANBMY3PRC3M62O-0	2026-11-10T08:00:01.000Z	1
q-ANCMY3PRCIO62O-0	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRCIO62O-1	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRCIO62O-2	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRCIO62O-3	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRCIO62O-4	2026-11-10T08:00:03.000Z	3
q-ANAMY3PRUSEF4S-0	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRUSEF4S-1	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRUSEF4S-2	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRUSEF4S-3	2026-11-10T08:00:01.000Z	1
q-ANAMY3PRUSEF4S-4	2026-11-10T08:00:01.000Z	1
q-ANBMY3PRV4KF4S-0	2026-11-10T08:00:01.000Z	1
q-ANCMY3PRVHCF4S-0	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRVHCF4S-1	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRVHCF4S-2	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRVHCF4S-3	2026-11-10T08:00:03.000Z	3
q-ANCMY3PRVHCF4S-4	2026-11-10T08:00:03.000Z	3
q-ANAMY3PSVHRA28-0	2026-11-10T08:00:01.000Z	1
q-ANAMY3PSVHRA28-1	2026-11-10T08:00:01.000Z	1
q-ANAMY3PSVHRA28-2	2026-11-10T08:00:01.000Z	1
q-ANAMY3PSVHRA28-3	2026-11-10T08:00:01.000Z	1
q-ANAMY3PSVHRA28-4	2026-11-10T08:00:01.000Z	1
q-ANBMY3PSVWMA28-0	2026-11-10T08:00:01.000Z	1
q-ANCMY3PSW7TA28-0	2026-11-10T08:00:03.000Z	3
q-ANCMY3PSW7TA28-1	2026-11-10T08:00:03.000Z	3
q-ANCMY3PSW7TA28-2	2026-11-10T08:00:03.000Z	3
q-ANCMY3PSW7TA28-3	2026-11-10T08:00:03.000Z	3
q-ANCMY3PSW7TA28-4	2026-11-10T08:00:03.000Z	3
\.


--
-- Data for Name: owner_credential; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.owner_credential (id, "passwordHash", "createdAt", "updatedAt") FROM stdin;
\.


--
-- Data for Name: owner_session; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.owner_session ("tokenHash", "ownerId", "createdAt", "expiresAt") FROM stdin;
\.


--
-- Data for Name: package; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.package (id, mode, source, "retiredAt") FROM stdin;
pkg-ANAMY3PRBO962O	tryout	custom	\N
\.


--
-- Data for Name: package_version; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.package_version ("packageId", version, "definitionJson", "titleId", "createdAt", "examConfigId", "examConfigVersion") FROM stdin;
pkg-ANAMY3PRBO962O	1	{"kind":"subtest","test":"TWK","itemCount":5,"competencyIds":["TWK.ANAMY3PRBO962OFE3150"]}	paket ANAMY3PRBO962O	2026-12-26T01:01:13.424Z	cfg-ANAMY3PRBO962O	1
\.


--
-- Data for Name: participant; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.participant (id, "tokenHash", "createdAt", "lastSeenAt") FROM stdin;
\.


--
-- Data for Name: provider; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.provider (id, "providerId", "defaultModel", "headersJson", "extraParamsJson", "baseUrl", preset, "timeoutMs", "capabilityFlagsJson", "testedAt", "modelCacheJson") FROM stdin;
\.


--
-- Data for Name: provisional_approval; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.provisional_approval (id, "configId", "configVersion", "scoringVersion", "regulatoryBasisHash", "approvedByUserAt", "approvedBy", "acknowledgedWarningsJson") FROM stdin;
apr_370d6edb-73b1-4e08-abd6-961e8b2632b5	cfg-ANAMY3PRBO962O	1	1	rh-ANAMY3PRBO962O	2026-12-26T01:01:13.428Z	local-user	["UNV-03","UNV-04","UNV-05","UNV-09","UNV-10"]
\.


--
-- Data for Name: question; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.question (id, test, "competencyId", stimulus, stem, "optionsJson", "answerKeyJson", explanation, "difficultyAiInitial", "empiricalDifficultyJson", lifecycle, "dynamicEligible", "answerKeyValidatedAt", "quarantinedReason", "provenanceJson", "contentHash", "taxonomyVersion", "contentVersion", "assetJson") FROM stdin;
q-ANAMY3PRBO962O-0	TWK	TWK.ANAMY3PRBO962OFE3150		s0	{"options":[{"key":"A","text":"A"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"},{"key":"E","text":"E"}]}	{"optionScores":{"A":0,"B":5,"C":0,"D":0,"E":0},"unansweredScore":0,"maxScore":5,"scoringVersion":1}	e	easy	\N	active	1	\N	\N	{"kind":"human"}	h-ANAMY3PRBO962O-0	2026	1	\N
q-ANAMY3PRBO962O-1	TWK	TWK.ANAMY3PRBO962OFE3150		s1	{"options":[{"key":"A","text":"A"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"},{"key":"E","text":"E"}]}	{"optionScores":{"A":0,"B":5,"C":0,"D":0,"E":0},"unansweredScore":0,"maxScore":5,"scoringVersion":1}	e	easy	\N	active	1	\N	\N	{"kind":"human"}	h-ANAMY3PRBO962O-1	2026	1	\N
q-ANAMY3PRBO962O-2	TWK	TWK.ANAMY3PRBO962OFE3150		s2	{"options":[{"key":"A","text":"A"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"},{"key":"E","text":"E"}]}	{"optionScores":{"A":0,"B":5,"C":0,"D":0,"E":0},"unansweredScore":0,"maxScore":5,"scoringVersion":1}	e	easy	\N	active	1	\N	\N	{"kind":"human"}	h-ANAMY3PRBO962O-2	2026	1	\N
q-ANAMY3PRBO962O-3	TWK	TWK.ANAMY3PRBO962OFE3150		s3	{"options":[{"key":"A","text":"A"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"},{"key":"E","text":"E"}]}	{"optionScores":{"A":0,"B":5,"C":0,"D":0,"E":0},"unansweredScore":0,"maxScore":5,"scoringVersion":1}	e	easy	\N	active	1	\N	\N	{"kind":"human"}	h-ANAMY3PRBO962O-3	2026	1	\N
q-ANAMY3PRBO962O-4	TWK	TWK.ANAMY3PRBO962OFE3150		s4	{"options":[{"key":"A","text":"A"},{"key":"B","text":"B"},{"key":"C","text":"C"},{"key":"D","text":"D"},{"key":"E","text":"E"}]}	{"optionScores":{"A":0,"B":5,"C":0,"D":0,"E":0},"unansweredScore":0,"maxScore":5,"scoringVersion":1}	e	easy	\N	active	1	\N	\N	{"kind":"human"}	h-ANAMY3PRBO962O-4	2026	1	\N
\.


--
-- Data for Name: question_report; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.question_report (id, "questionId", "contentVersion", "reportedAt", severity, category, note, resolution, "resolvedAt") FROM stdin;
\.


--
-- Data for Name: question_review; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.question_review (id, "questionId", reviewer, "reviewedAt", decision, activity, "editsJson", "answerKeyValidatedBy", "answerKeyValidatedAt", notes) FROM stdin;
\.


--
-- Data for Name: question_version; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.question_version ("questionId", "contentVersion", "contentHash", stem, "optionsJson", "answerKeyJson", explanation, "createdAt", "assetJson") FROM stdin;
\.


--
-- Data for Name: score_result; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.score_result ("sessionId", "snapshotVersion", "totalJson", "byTestJson", "byCompetencyJson", "byQuestionJson", "thresholdsJson", "verdictJson", "approvalJson", "blockedErrorCode", "verdictWithheldJson", "timingJson", "scoredAt") FROM stdin;
\.


--
-- Data for Name: secret_ref; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.secret_ref ("providerId", "keyLast4", "hasKey", "storeEntryName", "storeKind") FROM stdin;
\.


--
-- Data for Name: session; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.session (id, "examConfigId", "configVersion", "scoringVersion", mode, "packageId", "packageVersion", "rosterJson", status, "activeMs", "runningSince", "durationMs", "startedAt", "submittedAt", "participantId") FROM stdin;
\.


--
-- Data for Name: session_deletion; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.session_deletion (id, "sessionId", mode, "configId", "configVersion", "startedAt", "finishedAt", "questionCount", "deletedAt", "deletionKind") FROM stdin;
1256fcaf-c662-46f3-aac3-5d509fb77282	ses_9e7c4971-693c-4296-b896-5800f9d5efa3	tryout	cfg-ANAMY3PRBO962O	1	2026-12-26T01:01:13.465Z	2026-11-10T08:00:01.000Z	5	2026-12-26T01:01:13Z	user_delete
28f4a4da-fda0-4435-bb7c-c30104417c35	ses_11eaa9ad-4a61-4a31-a34a-a804f22f6cbe	tryout	cfg-ANBMY3PRC3M62O	1	2026-12-26T01:01:13.925Z	2026-11-10T08:00:01.000Z	1	2026-12-26T01:01:14Z	user_delete
bc9fe5a4-4b35-436a-b4a2-168ff8f15a18	ses_34c05a53-a7e6-4323-822e-2a45b29c6bdd	tryout	cfg-ANCMY3PRCIO62O	1	2026-11-10T08:00:00.000Z	2026-11-10T08:00:01.000Z	5	2026-12-26T01:01:14Z	user_delete
7946d9a2-0405-4d44-afe9-cd32411ff80d	ses_8b24444a-5e39-4857-97e8-e7b1949fbb2b	tryout	cfg-ANCMY3PRCIO62O	1	2026-11-10T08:00:01.000Z	2026-11-10T08:00:02.000Z	5	2026-12-26T01:01:14Z	user_delete
ccd95c3c-9c90-4f7a-abe8-a0b5e9a0492c	ses_b40cb7cb-8c54-41bb-8d4d-cbaa4062b6bb	tryout	cfg-ANCMY3PRCIO62O	1	2026-11-10T08:00:02.000Z	2026-11-10T08:00:03.000Z	5	2026-12-26T01:01:14Z	user_delete
28f0b0e1-5835-4c14-b139-a80265a4a665	ses_8a1c3de6-a830-4c3b-b85d-2439a44193c4	latihan	cfg-ANAMY3PRBO962O	1	2026-12-26T01:01:14.765Z	2026-12-26T01:01:14.765Z	0	2026-12-26T01:01:14Z	user_delete
4683da5d-72e1-4b0a-ad86-6fef3123235c	ses_a08b27b5-552a-45b9-b1ea-063a1cb1447f	tryout	cfg-ANAMY3PRUSEF4S	1	2026-12-26T01:01:38.184Z	2026-11-10T08:00:01.000Z	5	2026-12-26T01:01:38Z	user_delete
6dd583d1-fb03-4f4f-bba1-9a8f148b8eb6	ses_54c43107-74b3-432a-9ffe-105be897ce0d	tryout	cfg-ANBMY3PRV4KF4S	1	2026-12-26T01:01:38.568Z	2026-11-10T08:00:01.000Z	1	2026-12-26T01:01:38Z	user_delete
4780a4bb-ff69-404c-bcb6-611b17b0c57e	ses_62697d30-1d34-4d83-8761-bab45a33401e	tryout	cfg-ANCMY3PRVHCF4S	1	2026-11-10T08:00:00.000Z	2026-11-10T08:00:01.000Z	5	2026-12-26T01:01:39Z	user_delete
62544508-84e5-418c-90c2-eeda4067e362	ses_63e583b9-b8c5-4435-9418-8815b5701191	tryout	cfg-ANCMY3PRVHCF4S	1	2026-11-10T08:00:01.000Z	2026-11-10T08:00:02.000Z	5	2026-12-26T01:01:39Z	user_delete
76040845-1b5d-4da1-b76b-6bc190330e36	ses_a507a241-fbe0-4a5a-9bda-43d8809d476f	tryout	cfg-ANCMY3PRVHCF4S	1	2026-11-10T08:00:02.000Z	2026-11-10T08:00:03.000Z	5	2026-12-26T01:01:39Z	user_delete
79edea80-fa0e-41d3-8fa3-9d394610719f	ses_2eb674b9-d711-48ca-bdbc-b5fd28b810e8	latihan	cfg-ANAMY3PRBO962O	1	2026-12-26T01:01:39.408Z	2026-12-26T01:01:39.408Z	0	2026-12-26T01:01:39Z	user_delete
8add03ac-bcf5-4339-b075-3acfc235936f	ses_f7a34153-e59c-4f5e-a329-4d33513cf9cc	tryout	cfg-ANAMY3PSVHRA28	1	2026-12-26T01:02:25.812Z	2026-11-10T08:00:01.000Z	5	2026-12-26T01:02:26Z	user_delete
c44ad7ab-27aa-45ad-829e-5dc811ced49a	ses_70c6e00c-c253-4131-b8de-8c9be015676c	tryout	cfg-ANBMY3PSVWMA28	1	2026-12-26T01:02:26.345Z	2026-11-10T08:00:01.000Z	1	2026-12-26T01:02:26Z	user_delete
c5eb8b32-73a6-4f32-a034-0d1e4216e9ec	ses_97c952f6-cece-465d-b5f0-bb4dc8e3ec7e	tryout	cfg-ANCMY3PSW7TA28	1	2026-11-10T08:00:00.000Z	2026-11-10T08:00:01.000Z	5	2026-12-26T01:02:26Z	user_delete
f7c5783c-fb65-44f2-825e-0c3942ba954b	ses_bb8c51c9-a445-48ab-931e-31ddef871305	tryout	cfg-ANCMY3PSW7TA28	1	2026-11-10T08:00:01.000Z	2026-11-10T08:00:02.000Z	5	2026-12-26T01:02:26Z	user_delete
925d6cd1-a377-459c-8ea5-8c09c9bf1668	ses_1c0bc736-d1e8-4060-bf49-2b7bd9bcf4b1	tryout	cfg-ANCMY3PSW7TA28	1	2026-11-10T08:00:02.000Z	2026-11-10T08:00:03.000Z	5	2026-12-26T01:02:26Z	user_delete
2b4afaf6-c833-44b8-a2a2-76b353dfc50b	ses_e4e86ac6-a25e-4791-9d5c-0c4aeec992f9	latihan	cfg-ANAMY3PRBO962O	1	2026-12-26T01:02:27.078Z	2026-12-26T01:02:27.078Z	0	2026-12-26T01:02:27Z	user_delete
\.


--
-- Data for Name: session_snapshot; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.session_snapshot ("sessionId", "snapshotVersion", "questionsJson", "answerKeysJson", "configJson", "thresholdsJson", "approvalJson", "packageBindingJson", "timingJson", "rosterJson", "taxonomyVersion") FROM stdin;
\.


--
-- Data for Name: thresholds; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.thresholds ("examConfigId", mode, twk, tiu, tkp, total, "sourceJson") FROM stdin;
cfg-ANAMY3PRBO962O	total_only	\N	\N	\N	10	{"tier":"HISTORICAL","pathway":"CPNS"}
\.


--
-- Data for Name: validation_record; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public.validation_record (id, "questionId", "contentVersion", "contentHash", result, "layersJson", "validatorVersion", "validatedAt") FROM stdin;
\.


--
-- Name: _prisma_migrations _prisma_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public._prisma_migrations
    ADD CONSTRAINT _prisma_migrations_pkey PRIMARY KEY (id);


--
-- Name: ai_routing ai_routing_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_routing
    ADD CONSTRAINT ai_routing_pkey PRIMARY KEY (id);


--
-- Name: answer_sheet answer_sheet_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.answer_sheet
    ADD CONSTRAINT answer_sheet_pkey PRIMARY KEY ("sessionId", "questionId");


--
-- Name: backup_record backup_record_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_record
    ADD CONSTRAINT backup_record_pkey PRIMARY KEY (id);


--
-- Name: basis_ref basis_ref_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.basis_ref
    ADD CONSTRAINT basis_ref_pkey PRIMARY KEY (id);


--
-- Name: competency competency_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.competency
    ADD CONSTRAINT competency_pkey PRIMARY KEY (id);


--
-- Name: exam_config exam_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exam_config
    ADD CONSTRAINT exam_config_pkey PRIMARY KEY (id);


--
-- Name: generation_attempt generation_attempt_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generation_attempt
    ADD CONSTRAINT generation_attempt_pkey PRIMARY KEY (id);


--
-- Name: generation_batch generation_batch_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generation_batch
    ADD CONSTRAINT generation_batch_pkey PRIMARY KEY (id);


--
-- Name: generation_job generation_job_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generation_job
    ADD CONSTRAINT generation_job_pkey PRIMARY KEY (id);


--
-- Name: material material_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.material
    ADD CONSTRAINT material_pkey PRIMARY KEY (id);


--
-- Name: material_version material_version_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.material_version
    ADD CONSTRAINT material_version_pkey PRIMARY KEY ("materialId", version);


--
-- Name: notification notification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification
    ADD CONSTRAINT notification_pkey PRIMARY KEY (id);


--
-- Name: observed_question_history observed_question_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.observed_question_history
    ADD CONSTRAINT observed_question_history_pkey PRIMARY KEY ("questionId");


--
-- Name: owner_credential owner_credential_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.owner_credential
    ADD CONSTRAINT owner_credential_pkey PRIMARY KEY (id);


--
-- Name: owner_session owner_session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.owner_session
    ADD CONSTRAINT owner_session_pkey PRIMARY KEY ("tokenHash");


--
-- Name: package package_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package
    ADD CONSTRAINT package_pkey PRIMARY KEY (id);


--
-- Name: package_version package_version_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_version
    ADD CONSTRAINT package_version_pkey PRIMARY KEY ("packageId", version);


--
-- Name: participant participant_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.participant
    ADD CONSTRAINT participant_pkey PRIMARY KEY (id);


--
-- Name: participant participant_tokenHash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.participant
    ADD CONSTRAINT "participant_tokenHash_key" UNIQUE ("tokenHash");


--
-- Name: provider provider_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider
    ADD CONSTRAINT provider_pkey PRIMARY KEY (id);


--
-- Name: provisional_approval provisional_approval_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provisional_approval
    ADD CONSTRAINT provisional_approval_pkey PRIMARY KEY (id);


--
-- Name: question question_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question
    ADD CONSTRAINT question_pkey PRIMARY KEY (id);


--
-- Name: question_report question_report_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question_report
    ADD CONSTRAINT question_report_pkey PRIMARY KEY (id);


--
-- Name: question_review question_review_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question_review
    ADD CONSTRAINT question_review_pkey PRIMARY KEY (id);


--
-- Name: question_version question_version_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question_version
    ADD CONSTRAINT question_version_pkey PRIMARY KEY ("questionId", "contentVersion");


--
-- Name: score_result score_result_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.score_result
    ADD CONSTRAINT score_result_pkey PRIMARY KEY ("sessionId");


--
-- Name: secret_ref secret_ref_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secret_ref
    ADD CONSTRAINT secret_ref_pkey PRIMARY KEY ("providerId");


--
-- Name: session_deletion session_deletion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_deletion
    ADD CONSTRAINT session_deletion_pkey PRIMARY KEY (id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);


--
-- Name: session_snapshot session_snapshot_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_snapshot
    ADD CONSTRAINT session_snapshot_pkey PRIMARY KEY ("sessionId");


--
-- Name: thresholds thresholds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.thresholds
    ADD CONSTRAINT thresholds_pkey PRIMARY KEY ("examConfigId");


--
-- Name: validation_record validation_record_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.validation_record
    ADD CONSTRAINT validation_record_pkey PRIMARY KEY (id);


--
-- Name: answer_sheet_questionId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "answer_sheet_questionId_idx" ON public.answer_sheet USING btree ("questionId");


--
-- Name: generation_attempt_jobId_slotIndex_attemptNo_kind_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "generation_attempt_jobId_slotIndex_attemptNo_kind_key" ON public.generation_attempt USING btree ("jobId", "slotIndex", "attemptNo", kind);


--
-- Name: generation_job_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "generation_job_createdAt_idx" ON public.generation_job USING btree ("createdAt");


--
-- Name: generation_job_providerId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "generation_job_providerId_idx" ON public.generation_job USING btree ("providerId");


--
-- Name: generation_job_status_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX generation_job_status_id_idx ON public.generation_job USING btree (status, id) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text]));


--
-- Name: notification_type_entityId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "notification_type_entityId_key" ON public.notification USING btree (type, "entityId");


--
-- Name: notification_unread_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "notification_unread_createdAt_idx" ON public.notification USING btree ("createdAt") WHERE ("readAt" IS NULL);


--
-- Name: owner_session_expiresAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "owner_session_expiresAt_idx" ON public.owner_session USING btree ("expiresAt");


--
-- Name: provisional_approval_configId_configVersion_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "provisional_approval_configId_configVersion_idx" ON public.provisional_approval USING btree ("configId", "configVersion");


--
-- Name: question_active_dynamic_test_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX question_active_dynamic_test_id_idx ON public.question USING btree (test, id) WHERE ((lifecycle = 'active'::text) AND ("dynamicEligible" = 1));


--
-- Name: question_competencyId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "question_competencyId_idx" ON public.question USING btree ("competencyId");


--
-- Name: question_report_open_questionId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "question_report_open_questionId_idx" ON public.question_report USING btree ("questionId") WHERE (resolution IS NULL);


--
-- Name: session_examConfigId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "session_examConfigId_idx" ON public.session USING btree ("examConfigId");


--
-- Name: session_packageId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "session_packageId_idx" ON public.session USING btree ("packageId");


--
-- Name: session_participantId_startedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "session_participantId_startedAt_idx" ON public.session USING btree ("participantId", "startedAt" DESC);


--
-- Name: session_startedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "session_startedAt_idx" ON public.session USING btree ("startedAt");


--
-- Name: session_submitted_startedAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "session_submitted_startedAt_idx" ON public.session USING btree ("startedAt") WHERE (status = 'submitted'::text);


--
-- Name: answer_sheet answer_sheet_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER answer_sheet_guard BEFORE INSERT OR UPDATE ON public.answer_sheet FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_answer_sheet_guard();

ALTER TABLE public.answer_sheet ENABLE ALWAYS TRIGGER answer_sheet_guard;


--
-- Name: answer_sheet answer_sheet_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER answer_sheet_no_truncate BEFORE TRUNCATE ON public.answer_sheet FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.answer_sheet ENABLE ALWAYS TRIGGER answer_sheet_no_truncate;


--
-- Name: material_version material_version_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER material_version_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.material_version FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.material_version ENABLE ALWAYS TRIGGER material_version_append_only;


--
-- Name: package_version package_version_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER package_version_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.package_version FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.package_version ENABLE ALWAYS TRIGGER package_version_append_only;


--
-- Name: provider provider_delete_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER provider_delete_guard BEFORE DELETE ON public.provider FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_provider_guard();


--
-- Name: provisional_approval provisional_approval_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER provisional_approval_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.provisional_approval FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.provisional_approval ENABLE ALWAYS TRIGGER provisional_approval_append_only;


--
-- Name: question_report question_report_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER question_report_guard BEFORE DELETE OR UPDATE ON public.question_report FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_question_report_guard();

ALTER TABLE public.question_report ENABLE ALWAYS TRIGGER question_report_guard;


--
-- Name: question_report question_report_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER question_report_no_truncate BEFORE TRUNCATE ON public.question_report FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.question_report ENABLE ALWAYS TRIGGER question_report_no_truncate;


--
-- Name: question_review question_review_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER question_review_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.question_review FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.question_review ENABLE ALWAYS TRIGGER question_review_append_only;


--
-- Name: question_version question_version_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER question_version_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.question_version FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.question_version ENABLE ALWAYS TRIGGER question_version_append_only;


--
-- Name: score_result score_result_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER score_result_no_truncate BEFORE TRUNCATE ON public.score_result FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.score_result ENABLE ALWAYS TRIGGER score_result_no_truncate;


--
-- Name: score_result score_result_no_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER score_result_no_update BEFORE UPDATE ON public.score_result FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_score_result_guard();

ALTER TABLE public.score_result ENABLE ALWAYS TRIGGER score_result_no_update;


--
-- Name: session_deletion session_deletion_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER session_deletion_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.session_deletion FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.session_deletion ENABLE ALWAYS TRIGGER session_deletion_append_only;


--
-- Name: session session_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER session_no_truncate BEFORE TRUNCATE ON public.session FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.session ENABLE ALWAYS TRIGGER session_no_truncate;


--
-- Name: session_snapshot session_snapshot_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER session_snapshot_no_truncate BEFORE TRUNCATE ON public.session_snapshot FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.session_snapshot ENABLE ALWAYS TRIGGER session_snapshot_no_truncate;


--
-- Name: session_snapshot session_snapshot_no_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER session_snapshot_no_update BEFORE UPDATE ON public.session_snapshot FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_forbid_update();

ALTER TABLE public.session_snapshot ENABLE ALWAYS TRIGGER session_snapshot_no_update;


--
-- Name: session session_transition_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER session_transition_guard BEFORE DELETE OR UPDATE ON public.session FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_session_transition_guard();

ALTER TABLE public.session ENABLE ALWAYS TRIGGER session_transition_guard;


--
-- Name: thresholds thresholds_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER thresholds_guard BEFORE DELETE OR UPDATE ON public.thresholds FOR EACH ROW EXECUTE FUNCTION public.tryoutsim_thresholds_guard();

ALTER TABLE public.thresholds ENABLE ALWAYS TRIGGER thresholds_guard;


--
-- Name: validation_record validation_record_append_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER validation_record_append_only BEFORE DELETE OR UPDATE OR TRUNCATE ON public.validation_record FOR EACH STATEMENT EXECUTE FUNCTION public.tryoutsim_raise_append_only();

ALTER TABLE public.validation_record ENABLE ALWAYS TRIGGER validation_record_append_only;


--
-- Name: answer_sheet answer_sheet_questionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.answer_sheet
    ADD CONSTRAINT "answer_sheet_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES public.question(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: answer_sheet answer_sheet_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.answer_sheet
    ADD CONSTRAINT "answer_sheet_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public.session(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: basis_ref basis_ref_examConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.basis_ref
    ADD CONSTRAINT "basis_ref_examConfigId_fkey" FOREIGN KEY ("examConfigId") REFERENCES public.exam_config(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: competency competency_parentId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.competency
    ADD CONSTRAINT "competency_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES public.competency(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: generation_attempt generation_attempt_jobId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generation_attempt
    ADD CONSTRAINT "generation_attempt_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES public.generation_job(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: generation_batch generation_batch_jobId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generation_batch
    ADD CONSTRAINT "generation_batch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES public.generation_job(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: generation_job generation_job_providerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generation_job
    ADD CONSTRAINT "generation_job_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES public.provider(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: material_version material_version_materialId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.material_version
    ADD CONSTRAINT "material_version_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES public.material(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: owner_session owner_session_ownerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.owner_session
    ADD CONSTRAINT "owner_session_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES public.owner_credential(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: package_version package_version_packageId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_version
    ADD CONSTRAINT "package_version_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.package(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: provisional_approval provisional_approval_configId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provisional_approval
    ADD CONSTRAINT "provisional_approval_configId_fkey" FOREIGN KEY ("configId") REFERENCES public.exam_config(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: question question_competencyId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question
    ADD CONSTRAINT "question_competencyId_fkey" FOREIGN KEY ("competencyId") REFERENCES public.competency(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: question_report question_report_questionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question_report
    ADD CONSTRAINT "question_report_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES public.question(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: question_review question_review_questionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question_review
    ADD CONSTRAINT "question_review_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES public.question(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: question_version question_version_questionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.question_version
    ADD CONSTRAINT "question_version_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES public.question(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: score_result score_result_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.score_result
    ADD CONSTRAINT "score_result_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public.session(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: secret_ref secret_ref_providerId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.secret_ref
    ADD CONSTRAINT "secret_ref_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES public.provider(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: session session_examConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT "session_examConfigId_fkey" FOREIGN KEY ("examConfigId") REFERENCES public.exam_config(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: session session_packageId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT "session_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.package(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: session session_participantId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT "session_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES public.participant(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: session_snapshot session_snapshot_sessionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_snapshot
    ADD CONSTRAINT "session_snapshot_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public.session(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- Name: thresholds thresholds_examConfigId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.thresholds
    ADD CONSTRAINT "thresholds_examConfigId_fkey" FOREIGN KEY ("examConfigId") REFERENCES public.exam_config(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: validation_record validation_record_questionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.validation_record
    ADD CONSTRAINT "validation_record_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES public.question(id) ON UPDATE CASCADE ON DELETE RESTRICT;


--
-- PostgreSQL database dump complete
--

\unrestrict 3A5kdhyJYe32CBbznzS8rckRsIBSDCgMSlyoVdws5rT8epnLIzrIgGT5v0q98LH

