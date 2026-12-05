-- Step 14 — Down-migration for 012: drop the confirmation columns and
-- restore the step-13 status CHECK (without 'cancelled').

ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('pending', 'computing', 'waiting_approval', 'published', 'refused', 'failed'));
ALTER TABLE reports
  DROP COLUMN IF EXISTS requires_confirmation,
  DROP COLUMN IF EXISTS order_count;
