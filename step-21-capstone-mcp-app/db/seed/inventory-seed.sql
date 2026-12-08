-- db/seed/inventory-seed.sql
--
-- Seed data for Stockroom Inventory (step 21, M2): two sample
-- companies, so the M3 tools can be tested. This file is NOT a
-- migration: it is a one-off seed helper, so it is not recorded in
-- schema_migrations and must not be re-run blindly on every deploy.
-- Run AFTER migrations 017–018, against the step-21-capstone branch,
-- with psql:
--
--   psql "$NEON_URL" -f db/seed/inventory-seed.sql
--
-- Idempotent: every row carries a FIXED UUID, and every INSERT is
-- ON CONFLICT (org_id, id) DO NOTHING, so a second run changes
-- nothing. The two companies use distinct org_ids:
--
--   Company A — org_inventory_demo_a (the demo distributor):
--     2 suppliers, 12 inventory_products across 3 categories
--     (Furniture, Hardware, Lighting), 40 stock movements (receipts,
--     sales, one damage, one adjustment, two purchase_receipts tied
--     to PO-2026-003), 3 purchase orders (one draft, one sent, one
--     received), 2 supplier documents (terms + return rules) with 5
--     passages. Derived stock: 6 products low, 1 out (mattress),
--     5 ok — so list_low_stock has something to show.
--   Company B — org_inventory_demo_b (the second tenant, exists
--     ONLY to prove isolation — its data must never appear in
--     Company A's results):
--     1 supplier, 5 inventory_products, 10 movements, 1 draft PO,
--     2 supplier documents (terms + return rules) with 5 passages
--     (M5 — deliberately different terms from Company A, so the
--     retrieval eval can prove the same question returns each
--     company's own rule).
--
-- The tenant is set explicitly before each company's inserts
-- (migration 005 forces RLS, so one transaction can only ever see
-- one company's rows). Embeddings are left NULL: they are computed
-- by `npm run embed` in M5, and the search tools skip NULL rows.
-- created_by/approved_by are fixed sample user UUIDs (no FK — they
-- do not need to exist in D1 for the seed).

-- ============ Company A: org_inventory_demo_a ============
SELECT set_config('app.tenant_id', 'org_inventory_demo_a', true);

INSERT INTO tenants (org_id, tier) VALUES ('org_inventory_demo_a', 'shared')
ON CONFLICT (org_id) DO NOTHING;

-- Suppliers.
INSERT INTO suppliers (org_id, id, name, contact_name, email, phone, payment_terms, lead_time_days, notes) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000001', 'Karachi Timber & Hardware', 'Ahmed Raza', 'ahmed@kth.example', '+92-21-555-0101', 'Net 30', 7, 'Main timber supplier.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000002', 'Lahore Furniture Supplies', 'Sara Malik', 'sara@lfs.example', '+92-42-555-0202', 'Net 15', 5, 'Upholstery and fittings.')
ON CONFLICT (org_id, id) DO NOTHING;

-- Inventory products (12 across Furniture, Hardware, Lighting).
INSERT INTO inventory_products (org_id, id, sku, name, category, supplier_id, unit, unit_cost, sale_price, reorder_point, description) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000101', 'SOFA-3S-001', 'Three-Seater Sofa', 'Furniture', 'aaaaaaaa-0000-4000-8000-000000000001', 'piece', 45000.00, 65000.00, 3, 'A comfortable three-seater fabric sofa for living rooms.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000102', 'BED-DBL-002', 'Double Bed Frame', 'Furniture', 'aaaaaaaa-0000-4000-8000-000000000001', 'piece', 32000.00, 48000.00, 2, 'A sturdy wooden double bed frame with headboard.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000103', 'DIN-TBL-003', 'Dining Table (6-seater)', 'Furniture', 'aaaaaaaa-0000-4000-8000-000000000001', 'piece', 28000.00, 42000.00, 2, 'A six-seater wooden dining table.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000104', 'WARD-2D-004', 'Two-Door Wardrobe', 'Furniture', 'aaaaaaaa-0000-4000-8000-000000000002', 'piece', 22000.00, 34000.00, 2, 'A two-door wardrobe with shelves and hanging rail.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000105', 'CHAIR-OFF-005', 'Office Chair', 'Furniture', 'aaaaaaaa-0000-4000-8000-000000000002', 'piece', 8500.00, 13500.00, 5, 'An ergonomic office chair with lumbar support.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000106', 'HINGE-SS-006', 'Stainless Hinges (pair)', 'Hardware', 'aaaaaaaa-0000-4000-8000-000000000002', 'pair', 450.00, 750.00, 20, 'Stainless steel cabinet hinges, sold as a pair.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000107', 'HANDLE-BR-007', 'Brass Drawer Handle', 'Hardware', 'aaaaaaaa-0000-4000-8000-000000000002', 'piece', 180.00, 320.00, 30, 'A brass drawer handle with screws.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000108', 'SCREW-MIX-008', 'Mixed Screws Box', 'Hardware', 'aaaaaaaa-0000-4000-8000-000000000002', 'box', 600.00, 950.00, 10, 'A box of mixed wood screws in common sizes.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000109', 'LAMP-DSK-009', 'Desk Lamp', 'Lighting', 'aaaaaaaa-0000-4000-8000-000000000002', 'piece', 2200.00, 3600.00, 4, 'A small desk lamp with adjustable brightness.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000110', 'LAMP-FLR-010', 'Floor Lamp', 'Lighting', 'aaaaaaaa-0000-4000-8000-000000000002', 'piece', 4800.00, 7800.00, 3, 'A tall floor lamp with a fabric shade.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000111', 'BULB-LED-011', 'LED Bulb (9W)', 'Lighting', 'aaaaaaaa-0000-4000-8000-000000000002', 'piece', 320.00, 550.00, 25, 'A 9W LED bulb, warm white.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000112', 'MATTRESS-012', 'Double Mattress', 'Furniture', 'aaaaaaaa-0000-4000-8000-000000000001', 'piece', 18000.00, 27000.00, 2, 'A comfortable double mattress, medium firm.')
ON CONFLICT (org_id, id) DO NOTHING;

-- Stock movements (40). Derived on_hand after these:
--   P1 4 (ok) · P2 1 (low) · P3 3 (ok) · P4 2 (low) · P5 4 (low) ·
--   P6 53 (ok) · P7 25 (low) · P8 10 (low) · P9 5 (ok) ·
--   P10 2 (low) · P11 43 (ok) · P12 0 (out).
-- Two purchase_receipts are tied to PO-2026-003 (P3 +2, P12 +3).
-- One damage (P6, water damage) and one adjustment (P11, count fix).
INSERT INTO stock_movements (org_id, id, product_id, type, quantity, unit_cost, reference, reason, created_by) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000201', 'aaaaaaaa-0000-4000-8000-000000000101', 'purchase_receipt', 5, 45000.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000202', 'aaaaaaaa-0000-4000-8000-000000000101', 'sale', -2, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000203', 'aaaaaaaa-0000-4000-8000-000000000101', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000204', 'aaaaaaaa-0000-4000-8000-000000000101', 'purchase_receipt', 2, 45000.00, 'Restock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000205', 'aaaaaaaa-0000-4000-8000-000000000102', 'purchase_receipt', 4, 32000.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000206', 'aaaaaaaa-0000-4000-8000-000000000102', 'sale', -2, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000207', 'aaaaaaaa-0000-4000-8000-000000000102', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000208', 'aaaaaaaa-0000-4000-8000-000000000103', 'purchase_receipt', 2, 28000.00, 'PO-2026-003', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000209', 'aaaaaaaa-0000-4000-8000-000000000103', 'purchase_receipt', 3, 28000.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000210', 'aaaaaaaa-0000-4000-8000-000000000103', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000211', 'aaaaaaaa-0000-4000-8000-000000000103', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000212', 'aaaaaaaa-0000-4000-8000-000000000104', 'purchase_receipt', 4, 22000.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000213', 'aaaaaaaa-0000-4000-8000-000000000104', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000214', 'aaaaaaaa-0000-4000-8000-000000000104', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000215', 'aaaaaaaa-0000-4000-8000-000000000105', 'purchase_receipt', 10, 8500.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000216', 'aaaaaaaa-0000-4000-8000-000000000105', 'sale', -3, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000217', 'aaaaaaaa-0000-4000-8000-000000000105', 'sale', -2, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000218', 'aaaaaaaa-0000-4000-8000-000000000105', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000219', 'aaaaaaaa-0000-4000-8000-000000000106', 'purchase_receipt', 50, 450.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000220', 'aaaaaaaa-0000-4000-8000-000000000106', 'sale', -15, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000221', 'aaaaaaaa-0000-4000-8000-000000000106', 'damage', -2, NULL, NULL, 'Water damage in storage', 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000222', 'aaaaaaaa-0000-4000-8000-000000000106', 'purchase_receipt', 20, 450.00, 'Restock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000223', 'aaaaaaaa-0000-4000-8000-000000000107', 'purchase_receipt', 60, 180.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000224', 'aaaaaaaa-0000-4000-8000-000000000107', 'sale', -20, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000225', 'aaaaaaaa-0000-4000-8000-000000000107', 'sale', -10, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000226', 'aaaaaaaa-0000-4000-8000-000000000107', 'sale', -5, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000227', 'aaaaaaaa-0000-4000-8000-000000000108', 'purchase_receipt', 15, 600.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000228', 'aaaaaaaa-0000-4000-8000-000000000108', 'sale', -5, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000229', 'aaaaaaaa-0000-4000-8000-000000000109', 'purchase_receipt', 8, 2200.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000230', 'aaaaaaaa-0000-4000-8000-000000000109', 'sale', -3, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000231', 'aaaaaaaa-0000-4000-8000-000000000110', 'purchase_receipt', 5, 4800.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000232', 'aaaaaaaa-0000-4000-8000-000000000110', 'sale', -2, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000233', 'aaaaaaaa-0000-4000-8000-000000000110', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000234', 'aaaaaaaa-0000-4000-8000-000000000111', 'purchase_receipt', 40, 320.00, 'Opening stock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000235', 'aaaaaaaa-0000-4000-8000-000000000111', 'sale', -12, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000236', 'aaaaaaaa-0000-4000-8000-000000000111', 'adjustment', 5, NULL, NULL, 'Stock count correction', 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000237', 'aaaaaaaa-0000-4000-8000-000000000111', 'purchase_receipt', 10, 320.00, 'Restock', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000238', 'aaaaaaaa-0000-4000-8000-000000000112', 'purchase_receipt', 3, 18000.00, 'PO-2026-003', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000239', 'aaaaaaaa-0000-4000-8000-000000000112', 'sale', -1, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000240', 'aaaaaaaa-0000-4000-8000-000000000112', 'sale', -2, NULL, 'Sale to walk-in customer', NULL, 'aaaaaaaa-1111-4000-8000-000000000001')
ON CONFLICT (org_id, id) DO NOTHING;

-- Purchase orders (3: one draft, one sent, one received).
INSERT INTO purchase_orders (org_id, id, po_number, supplier_id, status, created_by, approved_by, notes, sent_at, received_at) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000301', 'PO-2026-001', 'aaaaaaaa-0000-4000-8000-000000000001', 'draft', 'aaaaaaaa-1111-4000-8000-000000000001', NULL, 'Restock sofas and beds.', NULL, NULL),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000302', 'PO-2026-002', 'aaaaaaaa-0000-4000-8000-000000000002', 'sent', 'aaaaaaaa-1111-4000-8000-000000000001', 'aaaaaaaa-1111-4000-8000-000000000001', 'Hardware restock.', now(), NULL),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000303', 'PO-2026-003', 'aaaaaaaa-0000-4000-8000-000000000001', 'received', 'aaaaaaaa-1111-4000-8000-000000000001', 'aaaaaaaa-1111-4000-8000-000000000001', 'Mattresses and dining tables.', now(), now())
ON CONFLICT (org_id, id) DO NOTHING;

-- PO lines (6). The received PO's lines are fully received.
INSERT INTO purchase_order_lines (org_id, id, po_id, product_id, quantity, unit_cost, received_qty) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000401', 'aaaaaaaa-0000-4000-8000-000000000301', 'aaaaaaaa-0000-4000-8000-000000000101', 2, 45000.00, 0),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000402', 'aaaaaaaa-0000-4000-8000-000000000301', 'aaaaaaaa-0000-4000-8000-000000000102', 3, 32000.00, 0),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000403', 'aaaaaaaa-0000-4000-8000-000000000302', 'aaaaaaaa-0000-4000-8000-000000000107', 20, 180.00, 0),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000404', 'aaaaaaaa-0000-4000-8000-000000000302', 'aaaaaaaa-0000-4000-8000-000000000111', 10, 320.00, 0),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000405', 'aaaaaaaa-0000-4000-8000-000000000303', 'aaaaaaaa-0000-4000-8000-000000000112', 3, 18000.00, 3),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000406', 'aaaaaaaa-0000-4000-8000-000000000303', 'aaaaaaaa-0000-4000-8000-000000000103', 2, 28000.00, 2)
ON CONFLICT (org_id, id) DO NOTHING;

-- Supplier documents (2) + passages (5). Embeddings left NULL for
-- `npm run embed` (M5); search tools skip NULL rows.
INSERT INTO supplier_documents (org_id, id, supplier_id, title, body) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000501', 'aaaaaaaa-0000-4000-8000-000000000001', 'Karachi Timber — Payment Terms', 'Payment terms for Karachi Timber & Hardware. Net 30 from invoice date. Orders over PKR 500,000 are paid on 30-day credit terms; all other orders are paid in advance. Late payments incur a 2% monthly surcharge.'),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000502', 'aaaaaaaa-0000-4000-8000-000000000001', 'Karachi Timber — Return Rules', 'Return rules for Karachi Timber & Hardware. Damaged goods may be returned within 14 days of delivery for a full refund or replacement. Custom-cut timber cannot be returned.')
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO supplier_document_passages (org_id, id, document_id, line, text, embedding) VALUES
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000601', 'aaaaaaaa-0000-4000-8000-000000000501', 1, 'Payment is due within 30 days of the invoice date (Net 30).', NULL),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000602', 'aaaaaaaa-0000-4000-8000-000000000501', 2, 'Orders over PKR 500,000 are paid on 30-day credit terms; all other orders are paid in advance.', NULL),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000603', 'aaaaaaaa-0000-4000-8000-000000000501', 3, 'Late payments incur a 2% monthly surcharge.', NULL),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000604', 'aaaaaaaa-0000-4000-8000-000000000502', 1, 'Damaged goods may be returned within 14 days of delivery for a full refund or replacement.', NULL),
  ('org_inventory_demo_a', 'aaaaaaaa-0000-4000-8000-000000000605', 'aaaaaaaa-0000-4000-8000-000000000502', 2, 'Custom-cut timber cannot be returned.', NULL)
ON CONFLICT (org_id, id) DO NOTHING;

-- ============ Company B: org_inventory_demo_b ============
SELECT set_config('app.tenant_id', 'org_inventory_demo_b', true);

INSERT INTO tenants (org_id, tier) VALUES ('org_inventory_demo_b', 'shared')
ON CONFLICT (org_id) DO NOTHING;

INSERT INTO suppliers (org_id, id, name, contact_name, email, phone, payment_terms, lead_time_days, notes) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000001', 'Rawalpindi Office Supplies', 'Bilal Ahmed', 'bilal@ros.example', '+92-51-555-0303', 'COD', 3, 'Stationery supplier.')
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO inventory_products (org_id, id, sku, name, category, supplier_id, unit, unit_cost, sale_price, reorder_point, description) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000101', 'NOTE-A5-101', 'A5 Notebook', 'Stationery', 'bbbbbbbb-0000-4000-8000-000000000001', 'piece', 150.00, 250.00, 10, 'A ruled A5 notebook for daily notes.'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000102', 'PEN-BLK-102', 'Black Ballpoint Pen', 'Stationery', 'bbbbbbbb-0000-4000-8000-000000000001', 'piece', 45.00, 80.00, 20, 'A smooth black ballpoint pen.'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000103', 'STAPLER-103', 'Heavy-Duty Stapler', 'Stationery', 'bbbbbbbb-0000-4000-8000-000000000001', 'piece', 1200.00, 1900.00, 3, 'A heavy-duty stapler for thick stacks of paper.'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000104', 'FOLDER-104', 'Lever Arch Folder', 'Stationery', 'bbbbbbbb-0000-4000-8000-000000000001', 'piece', 350.00, 550.00, 8, 'A lever arch folder for filing documents.'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000105', 'TAPE-105', 'Packing Tape Roll', 'Stationery', 'bbbbbbbb-0000-4000-8000-000000000001', 'roll', 220.00, 380.00, 12, 'A roll of clear packing tape.')
ON CONFLICT (org_id, id) DO NOTHING;

-- Stock movements (10). Derived on_hand: B1 20 · B2 35 · B3 4 · B4 8 · B5 14.
INSERT INTO stock_movements (org_id, id, product_id, type, quantity, unit_cost, reference, reason, created_by) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000201', 'bbbbbbbb-0000-4000-8000-000000000101', 'purchase_receipt', 30, 150.00, 'Opening stock', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000202', 'bbbbbbbb-0000-4000-8000-000000000101', 'sale', -10, NULL, 'Sale to walk-in customer', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000203', 'bbbbbbbb-0000-4000-8000-000000000102', 'purchase_receipt', 50, 45.00, 'Opening stock', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000204', 'bbbbbbbb-0000-4000-8000-000000000102', 'sale', -15, NULL, 'Sale to walk-in customer', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000205', 'bbbbbbbb-0000-4000-8000-000000000103', 'purchase_receipt', 6, 1200.00, 'Opening stock', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000206', 'bbbbbbbb-0000-4000-8000-000000000103', 'sale', -2, NULL, 'Sale to walk-in customer', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000207', 'bbbbbbbb-0000-4000-8000-000000000104', 'purchase_receipt', 12, 350.00, 'Opening stock', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000208', 'bbbbbbbb-0000-4000-8000-000000000104', 'sale', -4, NULL, 'Sale to walk-in customer', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000209', 'bbbbbbbb-0000-4000-8000-000000000105', 'purchase_receipt', 20, 220.00, 'Opening stock', NULL, 'bbbbbbbb-1111-4000-8000-000000000001'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000210', 'bbbbbbbb-0000-4000-8000-000000000105', 'sale', -6, NULL, 'Sale to walk-in customer', NULL, 'bbbbbbbb-1111-4000-8000-000000000001')
ON CONFLICT (org_id, id) DO NOTHING;

-- One draft PO.
INSERT INTO purchase_orders (org_id, id, po_number, supplier_id, status, created_by, approved_by, notes, sent_at, received_at) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000301', 'PO-2026-001', 'bbbbbbbb-0000-4000-8000-000000000001', 'draft', 'bbbbbbbb-1111-4000-8000-000000000001', NULL, 'Stationery restock.', NULL, NULL)
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO purchase_order_lines (org_id, id, po_id, product_id, quantity, unit_cost, received_qty) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000401', 'bbbbbbbb-0000-4000-8000-000000000301', 'bbbbbbbb-0000-4000-8000-000000000101', 10, 150.00, 0),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000402', 'bbbbbbbb-0000-4000-8000-000000000301', 'bbbbbbbb-0000-4000-8000-000000000102', 20, 45.00, 0)
ON CONFLICT (org_id, id) DO NOTHING;

-- Supplier documents (2) + passages (5) for Company B — DELIBERATELY
-- DIFFERENT terms from Company A (A: Net 30 credit, 14-day returns;
-- B: advance/COD only, 7-day returns), so the same question must
-- return each company's own rule in the retrieval eval (M5). Embeddings
-- left NULL for `npm run embed` (M5); search tools skip NULL rows.
INSERT INTO supplier_documents (org_id, id, supplier_id, title, body) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000501', 'bbbbbbbb-0000-4000-8000-000000000001', 'Rawalpindi Office Supplies — Payment Terms', 'Payment terms for Rawalpindi Office Supplies. All orders are paid in advance (COD). No credit terms are offered. Orders over PKR 100,000 get a 5% discount if paid in advance.'),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000502', 'bbbbbbbb-0000-4000-8000-000000000001', 'Rawalpindi Office Supplies — Return Rules', 'Return rules for Rawalpindi Office Supplies. Unused stationery may be returned within 7 days of delivery for a full refund. Opened ink cartridges cannot be returned.')
ON CONFLICT (org_id, id) DO NOTHING;

INSERT INTO supplier_document_passages (org_id, id, document_id, line, text, embedding) VALUES
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000601', 'bbbbbbbb-0000-4000-8000-000000000501', 1, 'All orders are paid in advance (COD).', NULL),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000602', 'bbbbbbbb-0000-4000-8000-000000000501', 2, 'No credit terms are offered.', NULL),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000603', 'bbbbbbbb-0000-4000-8000-000000000501', 3, 'Orders over PKR 100,000 get a 5% discount if paid in advance.', NULL),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000604', 'bbbbbbbb-0000-4000-8000-000000000502', 1, 'Unused stationery may be returned within 7 days of delivery for a full refund.', NULL),
  ('org_inventory_demo_b', 'bbbbbbbb-0000-4000-8000-000000000605', 'bbbbbbbb-0000-4000-8000-000000000502', 2, 'Opened ink cartridges cannot be returned.', NULL)
ON CONFLICT (org_id, id) DO NOTHING;
