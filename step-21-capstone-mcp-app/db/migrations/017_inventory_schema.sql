-- Step 21 (M2) — Migration 017: the inventory schema.
--
-- The five core inventory tables + the stock_levels view, under the
-- same forced row-level security as every other business table
-- (migration 005): ENABLE + FORCE, one tenant_isolation policy
-- FOR ALL TO PUBLIC with USING and WITH CHECK on
-- org_id = current_setting('app.tenant_id', true). The connector role
-- is NOBYPASSRLS (migration 004), so the policies apply to it.
-- TRUNCATE is revoked from both roles that touch these tables (RLS
-- does not apply to TRUNCATE).
--
-- TWO DELIBERATE DEVIATIONS FROM DESIGN.md §3 (documented here so
-- the M3 builder is not surprised):
--
-- 1. The inventory catalog is named `inventory_products`, NOT
--    `products`. The sales `products` table (migration 002) still
--    exists and is still referenced by kept code — src/neon.ts sales
--    helpers, src/search.ts find_products, and the kept tests
--    (test/search.test.ts, test/production.test.ts seed and query the
--    sales products table: 9 products per company). Dropping or
--    renaming the sales table would break the M2 gate (typecheck +
--    kept tests). So the inventory catalog gets its own table.
--    M3 tools (list_products, get_product, find_products for
--    Inventory) read `inventory_products`, not `products`.
--
-- 2. `org_id` is TEXT, not uuid. DESIGN.md §3 writes "uuid", but the
--    existing schema convention (migrations 002/006/008) is TEXT —
--    Better Auth organization IDs are text, the tenant module sets
--    app.tenant_id as text, and the RLS comparison is text-to-text.
--    A uuid org_id would not match the tenants table or the tenant
--    module. The composite-key and RLS intent of the design is
--    preserved; only the type follows the existing schema.
--
-- Stock is derived, never stored (DESIGN.md §3): current stock is
-- SUM(quantity) over stock_movements. The stock_levels view computes
-- it per product (on_hand, reorder_point, status ok/low/out,
-- stock_value = on_hand × unit_cost). No denormalized stock column
-- exists, so it cannot drift. The view is security_invoker (the
-- default), so the underlying tables' RLS applies when it is queried.
--
-- Connector grants: SELECT, INSERT, UPDATE, DELETE on suppliers,
-- inventory_products, purchase_orders, purchase_order_lines; SELECT,
-- INSERT, UPDATE (no DELETE) on stock_movements — the ledger is
-- append-only, corrected by a compensating movement, never deleted
-- (DESIGN.md §7). SELECT on the stock_levels view.

CREATE TABLE IF NOT EXISTS suppliers (
  org_id         TEXT NOT NULL,
  id             UUID NOT NULL DEFAULT gen_random_uuid(),
  name           TEXT NOT NULL CHECK (length(trim(name)) > 0),
  contact_name   TEXT,
  email          TEXT,
  phone          TEXT,
  payment_terms  TEXT,
  lead_time_days INT,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE TABLE IF NOT EXISTS inventory_products (
  org_id               TEXT NOT NULL,
  id                   UUID NOT NULL DEFAULT gen_random_uuid(),
  sku                  TEXT NOT NULL CHECK (length(trim(sku)) > 0),
  name                 TEXT NOT NULL CHECK (length(trim(name)) > 0),
  category             TEXT,
  supplier_id          UUID,
  unit                 TEXT,
  unit_cost            NUMERIC(12, 2) CHECK (unit_cost >= 0),
  sale_price           NUMERIC(12, 2) CHECK (sale_price >= 0),
  reorder_point        INT NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  description          TEXT,
  description_embedding vector(1024),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id)
    REFERENCES suppliers (org_id, id)
    ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS stock_movements (
  org_id     TEXT NOT NULL,
  id         UUID NOT NULL DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  type       TEXT NOT NULL CHECK (type IN
    ('purchase_receipt', 'sale', 'return_in', 'return_out',
     'damage', 'adjustment', 'transfer')),
  quantity   INT NOT NULL,
  unit_cost  NUMERIC(12, 2) CHECK (unit_cost >= 0),
  reference  TEXT,
  reason     TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES inventory_products (org_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  org_id      TEXT NOT NULL,
  id          UUID NOT NULL DEFAULT gen_random_uuid(),
  po_number   TEXT NOT NULL CHECK (length(trim(po_number)) > 0),
  supplier_id UUID NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft', 'pending_approval', 'approved', 'sent', 'confirmed',
     'received', 'closed', 'cancelled')),
  created_by  UUID,
  approved_by UUID,
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ,
  sent_at     TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, po_number),
  FOREIGN KEY (org_id, supplier_id)
    REFERENCES suppliers (org_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  org_id       TEXT NOT NULL,
  id           UUID NOT NULL DEFAULT gen_random_uuid(),
  po_id        UUID NOT NULL,
  product_id   UUID NOT NULL,
  quantity     INT NOT NULL CHECK (quantity > 0),
  unit_cost    NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  received_qty INT NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, po_id)
    REFERENCES purchase_orders (org_id, id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES inventory_products (org_id, id),
  UNIQUE (org_id, po_id, product_id)
);

-- Indexes for the query paths the M3 tools use (same pattern as
-- migration 002): products by category and by supplier; movements by
-- product and by time; POs by supplier and by status; lines by PO.
CREATE INDEX IF NOT EXISTS idx_inventory_products_org_category
  ON inventory_products (org_id, category);
CREATE INDEX IF NOT EXISTS idx_inventory_products_org_supplier
  ON inventory_products (org_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_org_product
  ON stock_movements (org_id, product_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_org_created
  ON stock_movements (org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_org_supplier
  ON purchase_orders (org_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_org_status
  ON purchase_orders (org_id, status);
CREATE INDEX IF NOT EXISTS idx_po_lines_org_po
  ON purchase_order_lines (org_id, po_id);
CREATE INDEX IF NOT EXISTS idx_po_lines_org_product
  ON purchase_order_lines (org_id, product_id);

-- The stock_levels view: derived stock per product. on_hand is the
-- sum of signed movement quantities (receipts/returns-in positive;
-- sales/returns-out/damage negative; adjustments signed). A product
-- with no movements has on_hand 0 (LEFT JOIN + COALESCE). Status is
-- 'out' at 0 or below, 'low' at or below the reorder point, else
-- 'ok'. stock_value uses the latest unit_cost (DESIGN.md §10,
-- open question 2 — latest cost for v1, weighted-average later).
CREATE OR REPLACE VIEW stock_levels AS
SELECT
  p.org_id,
  p.id AS product_id,
  p.sku,
  p.name,
  p.category,
  p.reorder_point,
  COALESCE(SUM(m.quantity), 0)::INT AS on_hand,
  CASE
    WHEN COALESCE(SUM(m.quantity), 0) <= 0 THEN 'out'
    WHEN COALESCE(SUM(m.quantity), 0) <= p.reorder_point THEN 'low'
    ELSE 'ok'
  END AS status,
  (COALESCE(SUM(m.quantity), 0) * p.unit_cost)::NUMERIC(12, 2) AS stock_value
FROM inventory_products p
LEFT JOIN stock_movements m
  ON m.org_id = p.org_id AND m.product_id = p.id
GROUP BY p.org_id, p.id, p.sku, p.name, p.category,
  p.reorder_point, p.unit_cost;

-- Forced RLS + tenant_isolation on all five tables (migration 005
-- pattern).
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON suppliers
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE inventory_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_products
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_movements
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_orders
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_order_lines
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Connector grants. The ledger (stock_movements) gets no DELETE:
-- movements are never deleted, only corrected by a compensating
-- movement (DESIGN.md §7). The view gets SELECT only.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON suppliers, inventory_products, purchase_orders, purchase_order_lines
  TO stockroom_connector;

GRANT SELECT, INSERT, UPDATE
  ON stock_movements
  TO stockroom_connector;

GRANT SELECT ON stock_levels TO stockroom_connector;

REVOKE TRUNCATE ON
  suppliers, inventory_products, stock_movements,
  purchase_orders, purchase_order_lines
  FROM stockroom_connector, CURRENT_USER;
