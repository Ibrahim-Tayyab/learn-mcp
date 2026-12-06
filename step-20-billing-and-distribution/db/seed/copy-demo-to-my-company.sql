-- db/seed/copy-demo-to-my-company.sql
--
-- Copies the demo company's seeded sales (org_demo_stockroom, loaded by
-- migration 001 and normalized by 003) into the signed-in user's own
-- company, so the sales tools return data for that company.
-- Run AFTER migrations 001–003, against the step-07 branch, with psql:
--
--   psql "$NEON_URL" -v my_org_id="'org_<your-company-id>'" \
--     -f db/seed/copy-demo-to-my-company.sql
--
-- The org id comes from step 4's Better Auth organization for the
-- signed-in user — never hard-code it here, and never invent one. If
-- the script is run twice for the same org it does nothing the second
-- time (ON CONFLICT DO NOTHING on the natural keys), but the generated
-- UUIDs will differ between the demo and the copied rows: ids are
-- surrogates, and the copy maps them through the natural keys
-- (customer email, category name, product name, source_order_id).
-- This file is NOT a migration: it is a one-off seed helper, so it is
-- not recorded in schema_migrations and must not be re-run blindly on
-- every deploy. Requires the psql variable :my_org_id to be set.
--
-- STEP 06 NOTE — why the temp tables: migration 005 forces row-level
-- security, so one transaction can only ever see ONE company's rows.
-- This script reads company A (the demo company) and writes company B
-- (the target), which a single tenant setting cannot do: set the tenant
-- to the demo company and the INSERTs see nothing to copy; set it to
-- the target and the SELECTs see nothing to read. So the script reads
-- the demo rows into TEMP tables (session-local, never covered by the
-- policies) while the tenant is the demo company, then switches the
-- tenant to the target company and writes from the temp tables. On a
-- database without RLS yet (step 05), the set_config calls are
-- harmless and the script behaves exactly as before.

-- Read side: the tenant is the demo company.
SELECT set_config('app.tenant_id', 'org_demo_stockroom', true);

-- Drop first, so a second run in the SAME session (one pg client, one
-- psql session) does not fail on "relation already exists" — the temp
-- tables live for the session, and the script's idempotency claim
-- ("run twice, second time does nothing") must hold in-session too.
DROP TABLE IF EXISTS tmp_seed_customers, tmp_seed_categories,
  tmp_seed_products, tmp_seed_orders, tmp_seed_order_items, tmp_seed_flat;

CREATE TEMP TABLE tmp_seed_customers AS
SELECT name, email, city FROM customers
WHERE org_id = 'org_demo_stockroom';

CREATE TEMP TABLE tmp_seed_categories AS
SELECT name FROM categories
WHERE org_id = 'org_demo_stockroom';

CREATE TEMP TABLE tmp_seed_products AS
SELECT p.name, c.name AS category_name, p.current_price, p.description
FROM products p
JOIN categories c
  ON c.org_id = p.org_id AND c.category_id = p.category_id
WHERE p.org_id = 'org_demo_stockroom';

CREATE TEMP TABLE tmp_seed_orders AS
SELECT o.order_date, o.status, o.source_order_id, cu.email AS customer_email
FROM orders o
JOIN customers cu
  ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
WHERE o.org_id = 'org_demo_stockroom';

CREATE TEMP TABLE tmp_seed_order_items AS
SELECT o.source_order_id, p.name AS product_name, oi.quantity, oi.unit_price
FROM order_items oi
JOIN orders o
  ON o.org_id = oi.org_id AND o.order_id = oi.order_id
JOIN products p
  ON p.org_id = oi.org_id AND p.product_id = oi.product_id
WHERE oi.org_id = 'org_demo_stockroom';

CREATE TEMP TABLE tmp_seed_flat AS
SELECT order_id, order_date, customer_name, customer_email, customer_city,
  product_name, category_name, unit_price, quantity, line_total
FROM staging.flat_sales
WHERE org_id = 'org_demo_stockroom';

-- Write side: the tenant is the target company.
SELECT set_config('app.tenant_id', :'my_org_id', true);

-- Customers.
INSERT INTO customers (org_id, name, email, city)
SELECT :'my_org_id', name, email, city FROM tmp_seed_customers
ON CONFLICT (org_id, lower(email)) DO NOTHING;

-- Categories.
INSERT INTO categories (org_id, name)
SELECT :'my_org_id', name FROM tmp_seed_categories
ON CONFLICT (org_id, name) DO NOTHING;

-- Products (resolve the copied category by name). The description
-- travels with the product (step 08): migration 008 sets it on the
-- demo org's products, and the search tests embed it in-test to prove
-- find_products — a copied product without its description could
-- never match by meaning.
INSERT INTO products (org_id, category_id, name, current_price, description)
SELECT :'my_org_id', c2.category_id, t.name, t.current_price, t.description
FROM tmp_seed_products t
JOIN categories c2
  ON c2.org_id = :'my_org_id' AND c2.name = t.category_name
ON CONFLICT (org_id, name) DO NOTHING;

-- Orders (resolve the copied customer by email).
INSERT INTO orders (org_id, customer_id, order_date, status, source_order_id)
SELECT :'my_org_id', cu2.customer_id, t.order_date, t.status, t.source_order_id
FROM tmp_seed_orders t
JOIN customers cu2
  ON cu2.org_id = :'my_org_id' AND cu2.email = t.customer_email
ON CONFLICT DO NOTHING;

-- Order items (resolve the copied order and product by natural keys).
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT :'my_org_id', o2.order_id, p2.product_id, t.quantity, t.unit_price
FROM tmp_seed_order_items t
JOIN orders o2
  ON o2.org_id = :'my_org_id' AND o2.source_order_id = t.source_order_id
JOIN products p2
  ON p2.org_id = :'my_org_id' AND p2.name = t.product_name
ON CONFLICT (org_id, order_id, product_id) DO NOTHING;

-- Flat table (staging.flat_sales) — compare_designs runs the same
-- question against the flat table and the normalized tables, so the
-- target company needs the flat rows too. row_id is an identity
-- column, so it is not copied. Idempotent: the whole insert is a
-- no-op once any flat row exists for the target org.
INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, unit_price, quantity, line_total)
SELECT :'my_org_id', order_id, order_date, customer_name, customer_email,
  customer_city, product_name, category_name, unit_price, quantity, line_total
FROM tmp_seed_flat
WHERE NOT EXISTS (
  SELECT 1 FROM staging.flat_sales f WHERE f.org_id = :'my_org_id'
);
