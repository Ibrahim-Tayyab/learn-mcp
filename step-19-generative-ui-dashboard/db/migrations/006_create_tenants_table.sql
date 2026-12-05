-- Step 07 — Migration 006: the tenants table (the router's source of truth).
--
-- One row per company: which tier it is on (shared or enterprise) and,
-- for an enterprise company, the name of the Hyperdrive binding that
-- reaches its dedicated database. The router (src/tenant-router.ts)
-- reads this table from the shared database on every request — the
-- source of truth for routing is the shared DB, never a dedicated DB's
-- copy — and creates the row as 'shared' the first time a company is
-- seen. There is no other tier: a missing row means "shared".
--
-- RLS: the same tenant_isolation policy as the business tables
-- (migration 005). The router reads the tier inside a shared
-- transaction with the company set, so the policy passes for the
-- company's own row and hides every other company's row. A query with
-- no company set sees no rows: there is no default company.
--
-- The Worker connects as stockroom_connector (migration 004), so that
-- role gets SELECT + INSERT here: the tier read, and the lazy
-- first-seen insert. TRUNCATE is revoked from both roles that touch
-- the table (RLS does not apply to TRUNCATE), as in migration 005.

CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'shared'
    CHECK (tier IN ('shared', 'enterprise')),
  database_binding TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON tenants TO stockroom_connector;

REVOKE TRUNCATE ON tenants FROM stockroom_connector, CURRENT_USER;
