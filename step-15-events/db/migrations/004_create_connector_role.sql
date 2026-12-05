-- Step 06 — Migration 004: the least-privilege connector role.
--
-- The Worker connects to Neon as this role (through Hyperdrive), never
-- as the owner. It can read and write the business rows, but it cannot
-- change the schema, and — critically — it has NOBYPASSRLS, so the
-- row-level security policies from migration 005 apply to it.
--
-- This role is created HERE, in SQL — not in the Neon console or API.
-- A role made in the console/API joins neon_superuser and gets
-- BYPASSRLS, which skips every policy. The test in
-- test/production.test.ts reads rolbypassrls for this role and fails
-- if it is true.
--
-- The role is created NOLOGIN with NO PASSWORD in this file: a password
-- in a committed migration would be a secret in git. The operator sets
-- the password out of band (ALTER ROLE stockroom_connector PASSWORD
-- '...') when creating the Hyperdrive config, which needs it to log in
-- as this role. Until then the role cannot log in at all, which is the
-- safe default.
--
-- Grants: SELECT, INSERT, UPDATE, DELETE on the five business tables;
-- SELECT only on staging.flat_sales (compare_designs reads it, nothing
-- writes it); USAGE on the public and staging schemas. No CREATE, no
-- schema changes, no TRUNCATE (migration 005 revokes TRUNCATE
-- explicitly, because RLS does not apply to TRUNCATE).

CREATE ROLE stockroom_connector NOLOGIN NOBYPASSRLS;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items
  TO stockroom_connector;

GRANT SELECT ON staging.flat_sales TO stockroom_connector;
