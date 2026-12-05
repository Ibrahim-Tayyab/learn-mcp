-- Down-migration for 003_migrate_flat_to_normalized.sql.
-- DESTRUCTIVE BY DESIGN: empties all five normalized tables and drops
-- the quarantine table. Dev branches and test databases only — never
-- run against a database holding real sales data. The flat source rows
-- in staging.flat_sales are NOT touched, so re-applying 003 afterwards
-- rebuilds the normalized tables from the same source.
-- Run only via the migration runner's down path, or by hand with psql.

TRUNCATE customers, categories, products, orders, order_items CASCADE;
DROP TABLE IF EXISTS staging.unmigrated_rows;
