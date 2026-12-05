-- Step 10 — Migration 009: per-company playbook fields.
--
-- Three nullable columns on company_settings (the same table, same RLS,
-- same connector grants as migration 007 — the settings live in the
-- shared database even for enterprise companies; the dedicated database
-- holds business rows, the shared database holds the routing and
-- configuration truth). They hold the data the company-playbook skill
-- is rendered from: the monthly revenue target, the product terms, and
-- the sign-off steps. NULL means "never set" — the skill renders "not
-- set" for a NULL field rather than inventing a value.
--
-- The 500-character limits match the update_company_playbook tool's Zod
-- schema (src/playbook.ts); the CHECK constraints are the second line
-- of defence for any write that bypasses the tool. RLS is unchanged
-- (tenant_isolation on org_id, migration 005/007); the connector role
-- already has SELECT + INSERT + UPDATE on this table.

ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS sales_target NUMERIC CHECK (sales_target >= 0),
  ADD COLUMN IF NOT EXISTS product_terms TEXT
    CHECK (product_terms IS NULL OR length(product_terms) <= 500),
  ADD COLUMN IF NOT EXISTS sign_off_steps TEXT
    CHECK (sign_off_steps IS NULL OR length(sign_off_steps) <= 500);
