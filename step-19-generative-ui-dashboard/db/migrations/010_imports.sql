-- Step 12 — Migration 010: bulk order imports (Queues).
-- Two new tables, both under the same forced row-level security as
-- every other business table (migration 005):
--   imports: one row per bulk import, owned by the company that started
--     it; the tool inserts it (status 'pending'), the consumer updates
--     its counters and finishes it ('done') or refuses it ('refused').
--   import_rows: one row per CSV data row, keyed by (org_id, import_id,
--     row_number) — the idempotency claim AND the failure record in one
--     table. A row is either done with an order_id, or failed with a
--     reason; 'claimed' exists only inside the single transaction that
--     claims the row and creates its order, so a retried message can
--     never create a duplicate order or double-count a row.
-- The org_id is TEXT (Better Auth string ids), like every other table.
-- Connector grants: SELECT, INSERT, UPDATE, DELETE on both tables (the
-- tool inserts imports; the consumer inserts/updates rows and counters).
-- No CREATE, no TRUNCATE (revoked from both roles, as in 005 — RLS
-- does not apply to TRUNCATE).

CREATE TABLE IF NOT EXISTS imports (
  id             UUID NOT NULL DEFAULT gen_random_uuid(),
  org_id         TEXT NOT NULL,
  user_id        TEXT NOT NULL,
  name           TEXT,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'processing', 'done', 'refused')),
  total_rows     INT NOT NULL CHECK (total_rows >= 0),
  done_rows      INT NOT NULL DEFAULT 0 CHECK (done_rows >= 0),
  failed_rows    INT NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
  refused_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS import_rows (
  org_id     TEXT NOT NULL,
  import_id  UUID NOT NULL REFERENCES imports (id) ON DELETE CASCADE,
  row_number INT NOT NULL CHECK (row_number >= 1),
  order_id   UUID,
  status     TEXT NOT NULL DEFAULT 'claimed'
             CHECK (status IN ('claimed', 'done', 'failed')),
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number)
);

CREATE INDEX IF NOT EXISTS import_rows_import_id_idx
  ON import_rows (import_id);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON imports, import_rows
  TO stockroom_connector;

REVOKE TRUNCATE ON imports, import_rows
  FROM stockroom_connector, CURRENT_USER;
