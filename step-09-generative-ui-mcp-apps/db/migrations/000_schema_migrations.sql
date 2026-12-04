-- Step 05 — Migration 000: migration-tracking table.
--
-- Purpose: the migration runner records every applied migration here so
-- each file runs exactly once, in order, on every database (dev branch,
-- step-07 branch, test database). The runner creates this table itself
-- before applying 001+ if it does not exist; this file exists so the
-- table is also visible in the numbered sequence and in code review.
-- There is deliberately NO down-migration for 000: dropping the tracking
-- table would make the runner re-apply every migration.
-- Applied by: scripts/migrate.mjs (to be written by the Step 05 builder;
-- see db/migrations/README.md). Never edited by hand after applying.

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version     TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
