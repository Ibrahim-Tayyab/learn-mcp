-- Step 13 — Migration 011: sales reports (Workflows).
-- One table, under the same forced row-level security as every other
-- business table (migration 005):
--   reports: one row per Workflow run, owned by the company that
--     started it. The Workflow's record-run step inserts it (status
--     'computing'); save-report upserts the computed totals and sets
--     'waiting_approval'; the publish step sets 'published', or
--     'refused' with a reason when the starter lost membership or the
--     approver lost admin rights, or the approval timed out.
-- The org_id is TEXT (Better Auth string ids), like every other table.
-- totals is JSONB: { byMonth: [{month, orders, revenue}], byProduct:
-- [{product, orders, revenue}], byCustomer: [{customer, orders,
-- totalSpent}], grand: {orders, revenue} }.
-- run_id is UNIQUE: the save-report upsert keys on it, so a retried
-- step writes the same row.
-- Connector grants: SELECT, INSERT, UPDATE, DELETE (the tools read
-- status; the Workflow inserts and updates). No CREATE, no TRUNCATE
-- (revoked from both roles, as in 005 — RLS does not apply to
-- TRUNCATE).

CREATE TABLE IF NOT EXISTS reports (
  id             UUID NOT NULL DEFAULT gen_random_uuid(),
  org_id         TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  run_id         TEXT NOT NULL,
  year           INT NOT NULL CHECK (year >= 2000 AND year <= 2100),
  name           TEXT,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'computing', 'waiting_approval', 'published', 'refused', 'failed')),
  totals         JSONB,
  refused_reason TEXT,
  error          TEXT,
  published_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (run_id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reports
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON reports
  TO stockroom_connector;

REVOKE TRUNCATE ON reports
  FROM stockroom_connector, CURRENT_USER;
