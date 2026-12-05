-- Step 10 — Down-migration for 009: drop the playbook columns.
-- The three settings fields from migration 007 stay.

ALTER TABLE company_settings
  DROP COLUMN IF EXISTS sales_target,
  DROP COLUMN IF EXISTS product_terms,
  DROP COLUMN IF EXISTS sign_off_steps;
