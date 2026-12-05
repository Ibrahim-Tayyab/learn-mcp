-- Step 07 — Migration 007: per-company settings.
--
-- One row per company: the three fields the step README names —
-- currency, fiscal year start, sales threshold — nothing else is
-- invented. Read through the KV cache (key
-- org:<orgId>:settings, src/settings.ts) and written through it: a
-- write updates this row and DELETES the cache key (invalidation, not
-- a write-through update), so the next read re-populates from the
-- source of truth. The settings live in the shared database even for
-- enterprise companies — the dedicated database holds business rows;
-- the shared database holds the routing and configuration truth
-- (tenants, company_settings).
--
-- RLS: the same tenant_isolation policy as the business tables
-- (migration 005), on org_id. The Worker connects as
-- stockroom_connector (migration 004), so that role gets SELECT +
-- INSERT + UPDATE here. TRUNCATE is revoked from both roles that
-- touch the table (RLS does not apply to TRUNCATE), as in migration 005.

CREATE TABLE IF NOT EXISTS company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'USD'
    CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start TEXT NOT NULL DEFAULT '01-01'
    CHECK (fiscal_year_start ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  sales_threshold NUMERIC NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_connector;

REVOKE TRUNCATE ON company_settings FROM stockroom_connector, CURRENT_USER;
