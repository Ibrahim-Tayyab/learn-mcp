-- Step 05 — Migration 003: move staging.flat_sales into the 3NF tables.
--
-- Order of work (one form at a time, matching the DESIGN.md walkthrough):
--   0. Quarantine the rows that cannot be migrated honestly. The
--      multi-product row ORD-2026-028 stores "Desk Lamp; Notebook Set"
--      in one cell with one price and one quantity: there is no way to
--      know which product the price belongs to, so splitting it would
--      invent data. It goes to staging.unmigrated_rows with a reason,
--      and every step below skips it. compare_designs reports it.
--   1. customers: one row per (org, lower(email)). Where the flat rows
--      disagree (Bilal Ahmed: Islamabad vs Rawalpindi), the city from
--      the LATEST order wins (DISTINCT ON ... ORDER BY order_date DESC)
--      — a documented judgement call, not a fact the data supports;
--      compare_designs exposes the conflict.
--   2. categories: one row per (org, category_name).
--   3. products: one row per (org, product name); current_price is the
--      price on the LATEST order (so Wireless Mouse lands at 3200, the
--      October price, not the May 2900). Assumes a product name means
--      the same product in every category it appears under.
--   4. orders: one row per (org, order_id), keeping the spreadsheet
--      number as source_order_id; order_date is the date on the flat
--      rows (the seed keeps one date per order_id).
--   5. order_items: one row per surviving flat row, joined to the
--      resolved order and product. unit_price is copied verbatim from
--      the flat row — the deliberate copy: history, not catalog.
--
-- Idempotency: the migration is written to be safe to re-run on an
-- empty normalized schema only. The runner (000) records it as applied
-- and never re-runs it; re-running by hand on a populated schema would
-- duplicate customers/products (the UNIQUE indexes would reject the
-- second run — that is the guard, not a bug). Down-migration:
-- db/migrations/down/003_migrate_flat_to_normalized_down.sql (TRUNCATEs
-- the five normalized tables; dev-only, destructive by design).
--
-- Verification queries the builder runs after applying (not executed
-- here — no Neon account exists yet; see BLOCKERS.md):
--   SELECT count(*) FROM staging.flat_sales;            -- expect 28
--   SELECT count(*) FROM staging.unmigrated_rows;       -- expect 1
--   SELECT count(*) FROM customers;                     -- expect 5
--   SELECT count(*) FROM categories;                    -- expect 3
--   SELECT count(*) FROM products;                      -- expect 9
--   SELECT count(*) FROM orders;                        -- expect 27
--   SELECT count(*) FROM order_items;                   -- expect 27
--   -- Flat vs normalized revenue must agree except for the quarantined
--   -- row (2500.00): flat SUM(line_total) = normalized
--   -- SUM(quantity * unit_price) + 2500.00.

CREATE TABLE IF NOT EXISTS staging.unmigrated_rows (
  row_id     BIGINT NOT NULL PRIMARY KEY,
  org_id     TEXT NOT NULL,
  reason     TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 0. Quarantine.
INSERT INTO staging.unmigrated_rows (row_id, org_id, reason)
SELECT row_id, org_id,
       'product_name holds several products in one cell ('';''-separated); '
       || 'quantity/unit_price cannot be attributed to one product, so the row '
       || 'is excluded from the normalized tables instead of being split by guesswork.'
FROM staging.flat_sales
WHERE product_name LIKE '%;%'
ON CONFLICT (row_id) DO NOTHING;

-- 1. Customers (latest row wins on conflicts).
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (f.org_id, lower(f.customer_email))
  f.org_id, f.customer_name, lower(f.customer_email), f.customer_city
FROM staging.flat_sales f
WHERE f.row_id NOT IN (SELECT row_id FROM staging.unmigrated_rows)
  AND f.customer_email IS NOT NULL
ORDER BY f.org_id, lower(f.customer_email), f.order_date DESC;

-- 2. Categories.
INSERT INTO categories (org_id, name)
SELECT DISTINCT f.org_id, f.category_name
FROM staging.flat_sales f
WHERE f.row_id NOT IN (SELECT row_id FROM staging.unmigrated_rows)
  AND f.category_name IS NOT NULL
ON CONFLICT (org_id, name) DO NOTHING;

-- 3. Products (latest price wins).
INSERT INTO products (org_id, category_id, name, current_price)
SELECT DISTINCT ON (f.org_id, f.product_name)
  f.org_id, c.category_id, f.product_name, f.unit_price
FROM staging.flat_sales f
JOIN categories c
  ON c.org_id = f.org_id AND c.name = f.category_name
WHERE f.row_id NOT IN (SELECT row_id FROM staging.unmigrated_rows)
  AND f.product_name IS NOT NULL AND f.unit_price IS NOT NULL
ORDER BY f.org_id, f.product_name, f.order_date DESC
ON CONFLICT (org_id, name) DO NOTHING;

-- 4. Orders.
INSERT INTO orders (org_id, customer_id, order_date, source_order_id)
SELECT DISTINCT ON (f.org_id, f.order_id)
  f.org_id, cu.customer_id, f.order_date, f.order_id
FROM staging.flat_sales f
JOIN customers cu
  ON cu.org_id = f.org_id AND cu.email = lower(f.customer_email)
WHERE f.row_id NOT IN (SELECT row_id FROM staging.unmigrated_rows)
  AND f.order_id IS NOT NULL
ORDER BY f.org_id, f.order_id, f.order_date;

-- 5. Order items (unit_price copied verbatim — the deliberate copy).
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT f.org_id, o.order_id, p.product_id, f.quantity, f.unit_price
FROM staging.flat_sales f
JOIN orders o
  ON o.org_id = f.org_id AND o.source_order_id = f.order_id
JOIN products p
  ON p.org_id = f.org_id AND p.name = f.product_name
WHERE f.row_id NOT IN (SELECT row_id FROM staging.unmigrated_rows)
  AND f.quantity IS NOT NULL AND f.unit_price IS NOT NULL;
