-- db/seed/copy-demo-to-my-company.sql
--
-- Copies the demo company's seeded sales (org_demo_stockroom, loaded by
-- migration 001 and normalized by 003) into the signed-in user's own
-- company, so the read-only tools return data for that company.
-- Run AFTER migrations 001–003, against the step-05 branch, with psql:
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

-- Customers.
INSERT INTO customers (org_id, name, email, city)
SELECT :'my_org_id', name, email, city FROM customers
WHERE org_id = 'org_demo_stockroom'
ON CONFLICT (org_id, lower(email)) DO NOTHING;

-- Categories.
INSERT INTO categories (org_id, name)
SELECT :'my_org_id', name FROM categories
WHERE org_id = 'org_demo_stockroom'
ON CONFLICT (org_id, name) DO NOTHING;

-- Products (resolve the copied category by name).
INSERT INTO products (org_id, category_id, name, current_price)
SELECT :'my_org_id', c2.category_id, p.name, p.current_price
FROM products p
JOIN categories c1
  ON c1.org_id = p.org_id AND c1.category_id = p.category_id
JOIN categories c2
  ON c2.org_id = :'my_org_id' AND c2.name = c1.name
WHERE p.org_id = 'org_demo_stockroom'
ON CONFLICT (org_id, name) DO NOTHING;

-- Orders (resolve the copied customer by email).
INSERT INTO orders (org_id, customer_id, order_date, status, source_order_id)
SELECT :'my_org_id', cu2.customer_id, o.order_date, o.status, o.source_order_id
FROM orders o
JOIN customers cu1
  ON cu1.org_id = o.org_id AND cu1.customer_id = o.customer_id
JOIN customers cu2
  ON cu2.org_id = :'my_org_id' AND cu2.email = cu1.email
WHERE o.org_id = 'org_demo_stockroom'
ON CONFLICT DO NOTHING;

-- Order items (resolve the copied order and product by natural keys).
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT :'my_org_id', o2.order_id, p2.product_id, oi.quantity, oi.unit_price
FROM order_items oi
JOIN orders o1
  ON o1.org_id = oi.org_id AND o1.order_id = oi.order_id
JOIN orders o2
  ON o2.org_id = :'my_org_id' AND o2.source_order_id = o1.source_order_id
JOIN products p1
  ON p1.org_id = oi.org_id AND p1.product_id = oi.product_id
JOIN products p2
  ON p2.org_id = :'my_org_id' AND p2.name = p1.name
WHERE oi.org_id = 'org_demo_stockroom'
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
FROM staging.flat_sales
WHERE org_id = 'org_demo_stockroom'
  AND NOT EXISTS (
    SELECT 1 FROM staging.flat_sales f WHERE f.org_id = :'my_org_id'
  );
