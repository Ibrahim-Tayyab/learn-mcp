-- Step 06 — Migration 005: row-level security on every business table.
--
-- Book lessons 19.8/19.9. For each table: ENABLE + FORCE row level
-- security, and one tenant_isolation policy FOR ALL TO PUBLIC with the
-- same USING (which rows a query may see) and WITH CHECK (which rows
-- it may write): org_id = current_setting('app.tenant_id', true).
--
-- FORCE makes the policies apply even to the table's owner, so no role
-- the server connects as can skip them by accident. Because FORCE
-- applies to the owner too, the policy is FOR ALL TO PUBLIC (all
-- roles, not only the connector role): a policy only for the connector
-- role would leave the owner's seed and migration scripts seeing
-- nothing. Those scripts must therefore set the company the same way
-- the tools do — see db/seed/copy-demo-to-my-company.sql, which sets
-- app.tenant_id first (migrations 001–003 run BEFORE this file, so
-- the seed data is already in place when RLS is enabled).
--
-- Failing closed: current_setting('app.tenant_id', true) returns NULL
-- when no company is set, and org_id = NULL is never true — so a query
-- with no company set sees no rows and writes nothing. There is no
-- "default company" and no fallback.
--
-- staging.flat_sales gets the same policy (it carries org_id, and
-- compare_designs reads it with WHERE org_id = $1 — without the
-- policy that tool would rely on discipline alone). staging.unmigrated_rows
-- does not: it is a quarantine log, never read by a tool, and it carries
-- no org_id column to policy on.
--
-- TRUNCATE: RLS does not apply to TRUNCATE, so it is revoked from both
-- roles that touch these tables (book lesson 19.10). CURRENT_USER is
-- the owner running this migration; stockroom_connector is the Worker
-- role from migration 004. Any role created later must get the same
-- revoke. The data-matrix test asserts both revokes.

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_items
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON
  customers, categories, products, orders, order_items, staging.flat_sales
  FROM stockroom_connector, CURRENT_USER;
