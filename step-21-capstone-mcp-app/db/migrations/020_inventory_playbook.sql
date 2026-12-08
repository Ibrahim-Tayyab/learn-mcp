-- Step 21 (M5) — Migration 020: inventory playbook fields.
--
-- Three nullable columns on company_settings (the same table, same RLS,
-- same connector grants as migration 009 — the settings live in the
-- shared database even for enterprise companies; the dedicated database
-- holds business rows, the shared database holds the routing and
-- configuration truth). They hold the inventory data the
-- company-playbook skill is rendered from: the reorder rules, the
-- approvers, and the preferred suppliers. NULL means "never set" — the
-- skill renders "not set" for a NULL field rather than inventing a
-- value. The sales fields from migration 009 stay (the playbook still
-- carries them); the inventory fields are the ones the weekly
-- reorder review uses.
--
-- The 500-character limits match the update_company_playbook tool's Zod
-- schema (src/playbook.ts); the CHECK constraints are the second line
-- of defence for any write that bypasses the tool. RLS is unchanged
-- (tenant_isolation on org_id, migration 005/007); the connector role
-- already has SELECT + INSERT + UPDATE on this table.

ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS reorder_rules TEXT
    CHECK (reorder_rules IS NULL OR length(reorder_rules) <= 500),
  ADD COLUMN IF NOT EXISTS approvers TEXT
    CHECK (approvers IS NULL OR length(approvers) <= 500),
  ADD COLUMN IF NOT EXISTS preferred_suppliers TEXT
    CHECK (preferred_suppliers IS NULL OR length(preferred_suppliers) <= 500);
