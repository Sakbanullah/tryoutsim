-- Generation quota backfill (SEC-10). `20261226000500_generation_quota` filled `createdAt` with the migration time
-- for every job that already existed, so a whole history counted as "started in the last 24 hours" and the daily
-- allowance was spent until a day had passed. Those rows are history, not starts: move them outside any rolling
-- window. A job created after that migration keeps its real timestamp, so the allowance only counts genuine starts.
UPDATE "generation_job"
SET "createdAt" = '1970-01-01T00:00:00.000Z'
WHERE "createdAt"::timestamptz <= (
  SELECT "finished_at"
  FROM "_prisma_migrations"
  WHERE "migration_name" = '20261226000500_generation_quota' AND "finished_at" IS NOT NULL
);
