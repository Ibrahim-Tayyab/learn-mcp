-- Step 14 — Migration 012: report confirmation + cancellation.
-- 1. `order_count` + `requires_confirmation`: the start_sales_report
--    tool counts the year's orders before creating the Workflow (a cheap
--    COUNT, no orders read). When the count exceeds the confirmation
--    threshold (500 — see src/reports.ts REPORT_CONFIRM_THRESHOLD), the
--    task starts `input_required` and the Workflow waits for the user's
--    confirmation before reading any orders. The count is stored here so
--    `tasks/get` can state the size in its elicitation form without
--    re-querying.
-- 2. `'cancelled'` joins the status CHECK: `tasks/cancel` terminates the
--    Workflow instance and marks the row cancelled, so `get_report_status`
--    reports it too. (Postgres names an inline column CHECK
--    `reports_status_check`; the constraint is dropped and re-added with
--    the extra value. No data changes.)
-- RLS, grants and the connector role are unchanged (migration 011).

ALTER TABLE reports
  ADD COLUMN IF NOT EXISTS order_count INT,
  ADD COLUMN IF NOT EXISTS requires_confirmation BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('pending', 'computing', 'waiting_approval', 'published', 'refused', 'failed', 'cancelled'));
