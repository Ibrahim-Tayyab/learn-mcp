-- Step 05 — Migration 002: the normalized 3NF sales schema.
--
-- Five tables, each row owned by a company. Every primary key is the
-- composite (org_id, <id>), and every foreign key includes org_id, so no
-- row can point at another company's row (book lesson 19.7). Surrogate
-- UUID ids (gen_random_uuid(), built into Postgres 13+) are used instead
-- of the spreadsheet's text ids, because customer emails, product names
-- and order numbers can all change or collide; the spreadsheet's order
-- number is preserved as orders.source_order_id for traceability only.
--
-- Row-level security is NOT added here: RLS arrives in step 06
-- (AGENTS.md). In this step, tenant isolation rests on (a) org_id in
-- every key and every foreign key, and (b) every tool query filtering
-- WHERE org_id = $1 with the org taken from the verified token — never
-- from tool input. The Step 05 builder must not present this as
-- production isolation; step 06 hardens it.
--
-- The deliberate 3NF exception: order_items.unit_price. It copies the
-- catalog price at the time of sale, because the sale price must not
-- change when the catalog price does. products.current_price is the
-- price today; order_items.unit_price is the price that was charged.
-- line_total is a GENERATED STORED column (quantity * unit_price), so a
-- total can never drift from its parts.

CREATE TABLE IF NOT EXISTS customers (
  org_id      TEXT NOT NULL,
  customer_id UUID NOT NULL DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email       TEXT NOT NULL CHECK (email LIKE '%@%.%'),
  city        TEXT NOT NULL CHECK (length(trim(city)) > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, customer_id)
);

-- One customer per email per company, case-insensitively: the email is
-- the natural identity used to de-duplicate the flat rows in 003.
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_org_email
  ON customers (org_id, lower(email));

CREATE TABLE IF NOT EXISTS categories (
  org_id      TEXT NOT NULL,
  category_id UUID NOT NULL DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  org_id        TEXT NOT NULL,
  product_id    UUID NOT NULL DEFAULT gen_random_uuid(),
  category_id   UUID NOT NULL,
  name          TEXT NOT NULL CHECK (length(trim(name)) > 0),
  current_price NUMERIC(12, 2) NOT NULL CHECK (current_price >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES categories (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS orders (
  org_id          TEXT NOT NULL,
  order_id        UUID NOT NULL DEFAULT gen_random_uuid(),
  customer_id     UUID NOT NULL,
  order_date      DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'completed'
                  CHECK (status IN ('completed', 'cancelled', 'refunded')),
  source_order_id TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES customers (org_id, customer_id)
);

-- The spreadsheet's order number, unique per company when present, so a
-- migrated order can always be traced back to its flat row(s).
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_org_source_order_id
  ON orders (org_id, source_order_id)
  WHERE source_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  org_id        TEXT NOT NULL,
  order_item_id UUID NOT NULL DEFAULT gen_random_uuid(),
  order_id      UUID NOT NULL,
  product_id    UUID NOT NULL,
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  unit_price    NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
  line_total    NUMERIC(12, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
  PRIMARY KEY (org_id, order_item_id),
  FOREIGN KEY (org_id, order_id)
    REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES products (org_id, product_id),
  -- One line per product per order: a repeated product on one order is a
  -- single line with the quantities summed (assumption, see DESIGN.md).
  UNIQUE (org_id, order_id, product_id)
);

-- Indexes, chosen for the ten business questions (see QUESTIONS.md):
--   orders by customer  -> best_customers, top_customers_by_orders
--   orders by date      -> monthly_revenue, orders_by_month,
--                          average_order_value, monthly_top_product
--   items by order      -> every per-order total (the join all revenue
--                          questions use)
--   items by product    -> top_products, revenue_by_category,
--                          products_never_ordered
--   products by category -> revenue_by_category
CREATE INDEX IF NOT EXISTS idx_orders_org_customer
  ON orders (org_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_org_date
  ON orders (org_id, order_date);
CREATE INDEX IF NOT EXISTS idx_order_items_org_order
  ON order_items (org_id, order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_org_product
  ON order_items (org_id, product_id);
CREATE INDEX IF NOT EXISTS idx_products_org_category
  ON products (org_id, category_id);
