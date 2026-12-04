-- Step 05 — Migration 001: the flat sales spreadsheet as staging.flat_sales.
--
-- This is the "before" picture: one row per order line, exactly as the
-- messy spreadsheet arrives, with every fact repeated on every row.
-- Deliberate mess, kept on purpose so the anomalies are demonstrable:
--   * customer name / email / city repeated on every order line;
--   * product name / category / price repeated on every order line;
--   * one row (ORD-2026-028) stores TWO products in one product_name
--     cell ("Desk Lamp; Notebook Set") — the 1NF violation;
--   * one customer (Islamabad Traders) has two different cities
--     (Islamabad on most rows, Rawalpindi on ORD-2026-009) — the update
--     anomaly;
--   * one product (Wireless Mouse) has two different prices (3200 on
--     most rows, 2900 on ORD-2026-010) — the update anomaly;
--   * one customer (Multan Distributors) appears on exactly one order
--     (ORD-2026-022) — the delete anomaly: delete that order and the
--     customer is gone.
-- There is intentionally NO primary key on the business columns and NO
-- foreign key: a spreadsheet has none. row_id exists only so a single
-- flat row can be pointed at (e.g. by staging.unmigrated_rows in 003).
-- All business columns are nullable, because a spreadsheet cannot be
-- trusted to fill them in.
--
-- Seed scope (assumption, documented in DESIGN.md): 28 rows / 27 orders
-- spanning Jan–Dec 2026 for one demo company, org_id
-- 'org_demo_stockroom'. That is an illustrative year, not a production
-- volume; the builder may extend it, but every month must keep at least
-- one order or monthly_revenue has gaps. Currency is not modelled as a
-- column; the demo figures are used as plain amounts (PKR in the demo).

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id          TEXT NOT NULL,
  order_id        TEXT,
  order_date      DATE,
  customer_name   TEXT,
  customer_email  TEXT,
  customer_city   TEXT,
  product_name    TEXT,
  category_name   TEXT,
  unit_price      NUMERIC(12, 2),
  quantity        INTEGER,
  line_total      NUMERIC(12, 2)
);

-- Indexes for the compare_designs tool, which scans the flat table by
-- company and month / by customer email.
CREATE INDEX IF NOT EXISTS idx_flat_sales_org_date
  ON staging.flat_sales (org_id, order_date);
CREATE INDEX IF NOT EXISTS idx_flat_sales_org_email
  ON staging.flat_sales (org_id, lower(customer_email));

-- Seed: a year of realistic sales for the demo company.
-- order_id is the spreadsheet's order number (kept as text; the
-- normalized orders table preserves it as source_order_id).
INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, unit_price, quantity, line_total)
VALUES
  ('org_demo_stockroom', 'ORD-2026-001', '2026-01-12', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Desk Lamp', 'Office Supplies', 2500.00, 4, 10000.00),
  ('org_demo_stockroom', 'ORD-2026-002', '2026-01-20', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Notebook Set', 'Office Supplies', 850.00, 20, 17000.00),
  ('org_demo_stockroom', 'ORD-2026-003', '2026-02-05', 'Bilal Ahmed', 'bilal@isbtraders.pk', 'Islamabad', 'Ergonomic Chair', 'Furniture', 18500.00, 2, 37000.00),
  ('org_demo_stockroom', 'ORD-2026-004', '2026-02-18', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Wireless Mouse', 'Office Supplies', 3200.00, 10, 32000.00),
  ('org_demo_stockroom', 'ORD-2026-005', '2026-03-03', 'Sara Khan', 'sara@hydretail.pk', 'Hyderabad', 'Monitor', 'Electronics', 28000.00, 3, 84000.00),
  ('org_demo_stockroom', 'ORD-2026-006', '2026-03-15', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Standing Desk', 'Furniture', 42000.00, 1, 42000.00),
  ('org_demo_stockroom', 'ORD-2026-007', '2026-03-15', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Office Chair', 'Furniture', 12000.00, 2, 24000.00),
  ('org_demo_stockroom', 'ORD-2026-008', '2026-04-08', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Filing Cabinet', 'Furniture', 15000.00, 2, 30000.00),
  ('org_demo_stockroom', 'ORD-2026-009', '2026-04-22', 'Bilal Ahmed', 'bilal@isbtraders.pk', 'Rawalpindi', 'Notebook Set', 'Office Supplies', 850.00, 30, 25500.00),
  ('org_demo_stockroom', 'ORD-2026-010', '2026-05-06', 'Sara Khan', 'sara@hydretail.pk', 'Hyderabad', 'Wireless Mouse', 'Office Supplies', 2900.00, 5, 14500.00),
  ('org_demo_stockroom', 'ORD-2026-011', '2026-05-19', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Ergonomic Chair', 'Furniture', 18500.00, 1, 18500.00),
  ('org_demo_stockroom', 'ORD-2026-012', '2026-06-10', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Monitor', 'Electronics', 28000.00, 2, 56000.00),
  ('org_demo_stockroom', 'ORD-2026-013', '2026-06-24', 'Bilal Ahmed', 'bilal@isbtraders.pk', 'Islamabad', 'Desk Lamp', 'Office Supplies', 2500.00, 6, 15000.00),
  ('org_demo_stockroom', 'ORD-2026-014', '2026-07-07', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Standing Desk', 'Furniture', 42000.00, 1, 42000.00),
  ('org_demo_stockroom', 'ORD-2026-015', '2026-07-21', 'Sara Khan', 'sara@hydretail.pk', 'Hyderabad', 'Office Chair', 'Furniture', 12000.00, 4, 48000.00),
  ('org_demo_stockroom', 'ORD-2026-016', '2026-08-04', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Keyboard', 'Electronics', 4500.00, 8, 36000.00),
  ('org_demo_stockroom', 'ORD-2026-017', '2026-08-15', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Notebook Set', 'Office Supplies', 850.00, 50, 42500.00),
  ('org_demo_stockroom', 'ORD-2026-018', '2026-09-09', 'Bilal Ahmed', 'bilal@isbtraders.pk', 'Islamabad', 'Monitor', 'Electronics', 28000.00, 1, 28000.00),
  ('org_demo_stockroom', 'ORD-2026-019', '2026-09-23', 'Sara Khan', 'sara@hydretail.pk', 'Hyderabad', 'Ergonomic Chair', 'Furniture', 18500.00, 2, 37000.00),
  ('org_demo_stockroom', 'ORD-2026-020', '2026-10-05', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Wireless Mouse', 'Office Supplies', 3200.00, 12, 38400.00),
  ('org_demo_stockroom', 'ORD-2026-021', '2026-10-17', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Filing Cabinet', 'Furniture', 15000.00, 3, 45000.00),
  ('org_demo_stockroom', 'ORD-2026-022', '2026-10-28', 'Omar Sheikh', 'omar@multandist.pk', 'Multan', 'Desk Lamp', 'Office Supplies', 2500.00, 2, 5000.00),
  ('org_demo_stockroom', 'ORD-2026-023', '2026-11-08', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Monitor', 'Electronics', 28000.00, 2, 56000.00),
  ('org_demo_stockroom', 'ORD-2026-024', '2026-11-19', 'Bilal Ahmed', 'bilal@isbtraders.pk', 'Islamabad', 'Standing Desk', 'Furniture', 42000.00, 1, 42000.00),
  ('org_demo_stockroom', 'ORD-2026-025', '2026-11-25', 'Sara Khan', 'sara@hydretail.pk', 'Hyderabad', 'Keyboard', 'Electronics', 4500.00, 10, 45000.00),
  ('org_demo_stockroom', 'ORD-2026-026', '2026-12-03', 'Fatima Noor', 'fatima@lahoremart.pk', 'Lahore', 'Ergonomic Chair', 'Furniture', 18500.00, 3, 55500.00),
  ('org_demo_stockroom', 'ORD-2026-027', '2026-12-14', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Office Chair', 'Furniture', 12000.00, 2, 24000.00),
  ('org_demo_stockroom', 'ORD-2026-028', '2026-12-20', 'Ali Raza', 'ali@karachifoods.pk', 'Karachi', 'Desk Lamp; Notebook Set', 'Office Supplies', 2500.00, 1, 2500.00);
