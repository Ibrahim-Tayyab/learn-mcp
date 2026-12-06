-- Step 16 — Migration 015: the audit log.
--
-- One row per consequential tool call, written by the tool itself after
-- it runs (best-effort: a failed audit write never fails the tool — see
-- src/audit.ts). The columns are deliberately narrow: who (user_id),
-- where (org_id), what (tool), when (at), how it ended (result) and a
-- short detail (the id of the thing acted on, never arguments, secrets
-- or personal data). The log is append-only in practice: no tool ever
-- updates or deletes a row, and the table is under the same forced
-- row-level security as every other business table (migration 005), so
-- a company can only ever read its own rows.
--
-- Connector grants: SELECT, INSERT only — the Worker never updates or
-- deletes audit rows. No TRUNCATE (revoked from both roles, as in 005
-- — RLS does not apply to TRUNCATE).
-- RLS count: 14 -> 15 (production.test.ts).

CREATE TABLE IF NOT EXISTS audit_log (
  id         UUID NOT NULL DEFAULT gen_random_uuid(),
  org_id     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  tool       TEXT NOT NULL,
  result     TEXT NOT NULL CHECK (result IN ('ok', 'error', 'refused', 'declined')),
  detail     TEXT,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE INDEX IF NOT EXISTS idx_audit_log_org_at
  ON audit_log (org_id, at DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT
  ON audit_log
  TO stockroom_connector;

REVOKE TRUNCATE ON audit_log
  FROM stockroom_connector, CURRENT_USER;
