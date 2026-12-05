-- Down-migration for 004 (dev/test databases only, by hand, AFTER the
-- 005 down-migration). Revokes the connector role's grants, then drops
-- the role. Delete the schema_migrations row for 004 by hand
-- afterwards (or the runner refuses to re-apply it).

REVOKE SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items
  FROM stockroom_connector;

REVOKE SELECT ON staging.flat_sales FROM stockroom_connector;

REVOKE USAGE ON SCHEMA public, staging FROM stockroom_connector;

DROP ROLE IF EXISTS stockroom_connector;
