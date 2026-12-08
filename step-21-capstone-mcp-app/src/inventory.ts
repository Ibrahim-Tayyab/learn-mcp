// Step 21 (M3) — Inventory data layer.
//
// All SQL lives here, as fixed parameterized statements. Every SELECT
// carries an `org_id = $N` filter, every INSERT carries `org_id`, every
// UPDATE/DELETE is scoped by `org_id = $N AND id = $N` — the Step 06
// belt-and-braces rule: RLS is the backstop, the filter is the proof.
// The static query check (test/production.test.ts) covers the registry
// at the bottom of this file.
//
// Boundaries (ARCHITECTURE.md): this module never imports the `pg`
// driver and never opens a transaction — it only receives the
// transaction's query function (`tx`) from forTenant. It never takes a
// company or user id from tool input: orgId/userId arrive from the
// verified token, via the tool handler.
//
// Stock is derived, never stored (DESIGN.md §3): on_hand is
// SUM(quantity) over stock_movements, read through the stock_levels
// view. The ledger is append-only: movements are never deleted, only
// corrected by a compensating movement.

import type { TenantQuery } from "./neon";
import { SEARCH_SIMILARITY_THRESHOLD } from "./search";

// ---- Row shapes -------------------------------------------------------

export interface InventoryProduct {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  supplierId: string | null;
  unit: string | null;
  unitCost: number | null;
  salePrice: number | null;
  reorderPoint: number;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductWithStock extends InventoryProduct {
  onHand: number;
  status: "ok" | "low" | "out";
  stockValue: number;
}

export interface StockLevel {
  productId: string;
  sku: string;
  name: string;
  category: string | null;
  reorderPoint: number;
  onHand: number;
  status: "ok" | "low" | "out";
  stockValue: number;
}

export interface LowStockItem extends StockLevel {
  suggestedQty: number;
}

export interface StockMovement {
  id: string;
  productId: string;
  type: string;
  quantity: number;
  unitCost: number | null;
  reference: string | null;
  reason: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface Supplier {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  paymentTerms: string | null;
  leadTimeDays: number | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseOrderLine {
  id: string;
  poId: string;
  productId: string;
  productSku: string;
  productName: string;
  quantity: number;
  unitCost: number;
  receivedQty: number;
  lineTotal: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierName: string | null;
  status: string;
  createdBy: string | null;
  approvedBy: string | null;
  notes: string | null;
  createdAt: string;
  approvedAt: string | null;
  sentAt: string | null;
  receivedAt: string | null;
  lines: PurchaseOrderLine[];
  total: number;
}

export interface InventorySummary {
  totalSkus: number;
  lowStockCount: number;
  outOfStockCount: number;
  stockValue: number;
  openPoCount: number;
  pendingApprovalCount: number;
}

export interface SupplierTermPassage {
  documentId: string;
  documentTitle: string;
  line: number;
  text: string;
  similarity: number;
}

// ---- Value helpers (pg returns NUMERIC as string, dates as ISO) ------

function toNum(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}

function toStr(value: unknown): string {
  return String(value ?? "");
}

function toStrOrNull(value: unknown): string | null {
  return value == null ? null : String(value);
}

function toNumOrNull(value: unknown): number | null {
  return value == null ? null : toNum(value);
}

function toStatus(value: unknown): "ok" | "low" | "out" {
  const s = String(value ?? "");
  return s === "low" || s === "out" ? s : "ok";
}

// ---- Keyset cursors (same base64url JSON pattern as neon.ts) ---------

export function encodeProductCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify({ n: name, id }), "utf8").toString(
    "base64url",
  );
}

export function decodeProductCursor(cursor: string): {
  name: string;
  id: string;
} {
  const invalid = new Error(
    "Invalid page cursor: not a cursor returned by list_products. " +
      "Drop the cursor and start from the first page.",
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  const value = parsed as { n?: unknown; id?: unknown } | null;
  const name = typeof value?.n === "string" ? value.n : "";
  const id = typeof value?.id === "string" ? value.id : "";
  if (
    name.length === 0 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    throw invalid;
  }
  return { name, id };
}

export function encodePoCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt, id }), "utf8").toString(
    "base64url",
  );
}

export function decodePoCursor(cursor: string): {
  createdAt: string;
  id: string;
} {
  const invalid = new Error(
    "Invalid page cursor: not a cursor returned by list_purchase_orders. " +
      "Drop the cursor and start from the first page.",
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  const value = parsed as { t?: unknown; id?: unknown } | null;
  const createdAt = typeof value?.t === "string" ? value.t : "";
  const id = typeof value?.id === "string" ? value.id : "";
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(createdAt) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    throw invalid;
  }
  return { createdAt, id };
}

// ---- Fixed SQL (every query carries an org_id = $N filter) -----------

export const GET_PRODUCT_SQL =
  "SELECT p.id, p.sku, p.name, p.category, p.supplier_id, p.unit, " +
  "p.unit_cost, p.sale_price, p.reorder_point, p.description, " +
  "p.created_at, p.updated_at, s.on_hand, s.status, s.stock_value " +
  "FROM inventory_products p " +
  "JOIN stock_levels s ON s.org_id = p.org_id AND s.product_id = p.id " +
  "WHERE p.org_id = $1 AND p.id = $2";

export const GET_STOCK_LEVEL_SQL =
  "SELECT product_id, sku, name, category, reorder_point, on_hand, " +
  "status, stock_value FROM stock_levels " +
  "WHERE org_id = $1 AND product_id = $2";

export const LIST_LOW_STOCK_SQL =
  "SELECT product_id, sku, name, category, reorder_point, on_hand, " +
  "status, stock_value FROM stock_levels " +
  "WHERE org_id = $1 AND status IN ('low', 'out') " +
  "ORDER BY on_hand ASC, name ASC";

export const INSERT_PRODUCT_SQL =
  "INSERT INTO inventory_products " +
  "(org_id, sku, name, category, supplier_id, unit, unit_cost, " +
  "sale_price, reorder_point, description) " +
  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) " +
  "RETURNING id, sku, name, category, supplier_id, unit, unit_cost, " +
  "sale_price, reorder_point, description, created_at, updated_at";

export const GET_MOVEMENTS_SQL =
  "SELECT id, product_id, type, quantity, unit_cost, reference, " +
  "reason, created_by, created_at FROM stock_movements " +
  "WHERE org_id = $1 AND product_id = $2 " +
  "ORDER BY created_at DESC, id DESC LIMIT $3";

export const INSERT_MOVEMENT_SQL =
  "INSERT INTO stock_movements " +
  "(org_id, product_id, type, quantity, unit_cost, reference, reason, created_by) " +
  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) " +
  "RETURNING id, product_id, type, quantity, unit_cost, reference, " +
  "reason, created_by, created_at";

export const LIST_SUPPLIERS_SQL =
  "SELECT id, name, contact_name, email, phone, payment_terms, " +
  "lead_time_days, notes, created_at, updated_at FROM suppliers " +
  "WHERE org_id = $1 ORDER BY name ASC, id ASC";

export const GET_SUPPLIER_SQL =
  "SELECT id, name, contact_name, email, phone, payment_terms, " +
  "lead_time_days, notes, created_at, updated_at FROM suppliers " +
  "WHERE org_id = $1 AND id = $2";

export const GET_SUPPLIER_PRODUCTS_SQL =
  "SELECT p.id, p.sku, p.name, p.category, p.supplier_id, p.unit, " +
  "p.unit_cost, p.sale_price, p.reorder_point, p.description, " +
  "p.created_at, p.updated_at, s.on_hand, s.status, s.stock_value " +
  "FROM inventory_products p " +
  "JOIN stock_levels s ON s.org_id = p.org_id AND s.product_id = p.id " +
  "WHERE p.org_id = $1 AND p.supplier_id = $2 " +
  "ORDER BY p.name ASC, p.id ASC";

export const GET_SUPPLIER_OPEN_POS_SQL =
  "SELECT id, po_number, supplier_id, status, created_by, approved_by, " +
  "notes, created_at, approved_at, sent_at, received_at " +
  "FROM purchase_orders WHERE org_id = $1 AND supplier_id = $2 " +
  "AND status IN ('draft', 'pending_approval', 'approved', 'sent', 'confirmed') " +
  "ORDER BY created_at DESC, id DESC";

export const INSERT_SUPPLIER_IF_NEW_SQL =
  "INSERT INTO suppliers (org_id, name) VALUES ($1, $2) " +
  "ON CONFLICT (org_id, name) DO NOTHING RETURNING id";

export const INSERT_SUPPLIER_SQL =
  "INSERT INTO suppliers " +
  "(org_id, name, contact_name, email, phone, payment_terms, lead_time_days, notes) " +
  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) " +
  "RETURNING id, name, contact_name, email, phone, payment_terms, " +
  "lead_time_days, notes, created_at, updated_at";

export const NEXT_PO_NUMBER_SQL =
  "SELECT COALESCE(MAX(CAST(SUBSTRING(po_number FROM '^PO-[0-9]+-([0-9]+)$') AS INTEGER)), 0) AS max_n " +
  "FROM purchase_orders WHERE org_id = $1 " +
  "AND po_number ~ '^PO-[0-9]+-[0-9]+$'";

export const INSERT_PO_SQL =
  "INSERT INTO purchase_orders " +
  "(org_id, po_number, supplier_id, status, created_by, notes) " +
  "VALUES ($1, $2, $3, 'draft', $4, $5) " +
  "RETURNING id, po_number, supplier_id, status, created_by, " +
  "approved_by, notes, created_at, approved_at, sent_at, received_at";

export const INSERT_PO_LINE_SQL =
  "INSERT INTO purchase_order_lines " +
  "(org_id, po_id, product_id, quantity, unit_cost) " +
  "VALUES ($1, $2, $3, $4, $5) " +
  "RETURNING id, po_id, product_id, quantity, unit_cost, received_qty";

export const GET_PO_SQL =
  "SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name, " +
  "po.status, po.created_by, po.approved_by, po.notes, po.created_at, " +
  "po.approved_at, po.sent_at, po.received_at " +
  "FROM purchase_orders po " +
  "LEFT JOIN suppliers s ON s.org_id = po.org_id AND s.id = po.supplier_id " +
  "WHERE po.org_id = $1 AND po.id = $2";

export const GET_PO_LINES_SQL =
  "SELECT l.id, l.po_id, l.product_id, p.sku AS product_sku, " +
  "p.name AS product_name, l.quantity, l.unit_cost, l.received_qty " +
  "FROM purchase_order_lines l " +
  "JOIN inventory_products p ON p.org_id = l.org_id AND p.id = l.product_id " +
  "WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY l.id ASC";

export const GET_PO_LINE_SQL =
  "SELECT l.id, l.po_id, l.product_id, p.sku AS product_sku, " +
  "p.name AS product_name, l.quantity, l.unit_cost, l.received_qty, " +
  "po.status AS po_status, po.po_number " +
  "FROM purchase_order_lines l " +
  "JOIN inventory_products p ON p.org_id = l.org_id AND p.id = l.product_id " +
  "JOIN purchase_orders po ON po.org_id = l.org_id AND po.id = l.po_id " +
  "WHERE l.org_id = $1 AND l.id = $2";

export const UPDATE_PO_LINE_SQL =
  "UPDATE purchase_order_lines SET quantity = $3, unit_cost = $4 " +
  "WHERE org_id = $1 AND id = $2";

export const DELETE_PO_LINE_SQL =
  "DELETE FROM purchase_order_lines WHERE org_id = $1 AND id = $2";

export const UPDATE_PO_STATUS_SQL =
  "UPDATE purchase_orders SET status = $3, " +
  "approved_by = COALESCE($4, approved_by), " +
  "approved_at = COALESCE($5, approved_at), " +
  "sent_at = COALESCE($6, sent_at), " +
  "received_at = COALESCE($7, received_at) " +
  "WHERE org_id = $1 AND id = $2";

export const BUMP_RECEIVED_QTY_SQL =
  "UPDATE purchase_order_lines SET received_qty = received_qty + $3 " +
  "WHERE org_id = $1 AND id = $2";

export const PO_LINES_RECEIVED_SQL =
  "SELECT COUNT(*) AS open_lines FROM purchase_order_lines " +
  "WHERE org_id = $1 AND po_id = $2 AND received_qty < quantity";

export const LOOKUP_SUPPLIER_BY_NAME_SQL =
  "SELECT id FROM suppliers WHERE org_id = $1 AND name = $2";

export const UPSERT_PRODUCT_BY_SKU_SQL =
  "INSERT INTO inventory_products " +
  "(org_id, sku, name, category, supplier_id, unit, unit_cost, " +
  "sale_price, reorder_point) " +
  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, 0)) " +
  "ON CONFLICT (org_id, sku) DO UPDATE SET " +
  "name = EXCLUDED.name, " +
  "category = COALESCE(EXCLUDED.category, inventory_products.category), " +
  "supplier_id = COALESCE(EXCLUDED.supplier_id, inventory_products.supplier_id), " +
  "unit = COALESCE(EXCLUDED.unit, inventory_products.unit), " +
  "unit_cost = COALESCE(EXCLUDED.unit_cost, inventory_products.unit_cost), " +
  "sale_price = COALESCE(EXCLUDED.sale_price, inventory_products.sale_price), " +
  "reorder_point = COALESCE(EXCLUDED.reorder_point, inventory_products.reorder_point), " +
  "updated_at = now() " +
  "RETURNING id, sku";

export const INVENTORY_SUMMARY_SQL =
  "SELECT " +
  "(SELECT COUNT(*) FROM inventory_products WHERE org_id = $1) AS total_skus, " +
  "(SELECT COUNT(*) FROM stock_levels WHERE org_id = $1 AND status = 'low') AS low_count, " +
  "(SELECT COUNT(*) FROM stock_levels WHERE org_id = $1 AND status = 'out') AS out_count, " +
  "(SELECT COALESCE(SUM(stock_value), 0) FROM stock_levels WHERE org_id = $1) AS stock_value, " +
  "(SELECT COUNT(*) FROM purchase_orders WHERE org_id = $1 " +
  "AND status IN ('draft', 'pending_approval', 'approved', 'sent', 'confirmed')) AS open_pos, " +
  "(SELECT COUNT(*) FROM purchase_orders WHERE org_id = $1 AND status = 'pending_approval') AS pending_approvals";

export const SEARCH_SUPPLIER_TERMS_SQL =
  "SELECT p.document_id, d.title AS document_title, p.line, p.text, " +
  "1 - (p.embedding <=> $2::vector) AS similarity " +
  "FROM supplier_document_passages p " +
  "JOIN supplier_documents d ON d.org_id = p.org_id AND d.id = p.document_id " +
  "WHERE p.org_id = $1 AND p.embedding IS NOT NULL " +
  "AND 1 - (p.embedding <=> $2::vector) >= $3 " +
  "ORDER BY p.embedding <=> $2::vector ASC LIMIT $4";

// ---- Static query check registry (Step 06 pattern) --------------------

export function listInventoryQueries(): {
  name: string;
  kind: "select" | "insert" | "delete" | "update";
  text: string;
}[] {
  // The two list queries are built with every filter applied (the
  // step-06 list_orders pattern): the static check reads the fullest
  // form, so a filter added later cannot drop the org scope.
  const fullListProducts = buildListProductsQuery(
    "00000000-0000-0000-0000-000000000000",
    {
      category: "Test",
      supplierId: "00000000-0000-0000-0000-000000000000",
      lowStockOnly: true,
      limit: 5,
      cursor: encodeProductCursor(
        "Test",
        "00000000-0000-0000-0000-000000000000",
      ),
    },
  ).text;
  const fullListPos = buildListPurchaseOrdersQuery(
    "00000000-0000-0000-0000-000000000000",
    {
      status: "draft",
      supplierId: "00000000-0000-0000-0000-000000000000",
      limit: 5,
      cursor: encodePoCursor(
        "2026-01-01T00:00:00.000Z",
        "00000000-0000-0000-0000-000000000000",
      ),
    },
  ).text;
  return [
    { name: "list_products", kind: "select", text: fullListProducts },
    { name: "get_product", kind: "select", text: GET_PRODUCT_SQL },
    { name: "get_stock_level", kind: "select", text: GET_STOCK_LEVEL_SQL },
    { name: "list_low_stock", kind: "select", text: LIST_LOW_STOCK_SQL },
    {
      name: "insert_product",
      kind: "insert",
      text: INSERT_PRODUCT_SQL,
    },
    { name: "get_movements", kind: "select", text: GET_MOVEMENTS_SQL },
    {
      name: "insert_movement",
      kind: "insert",
      text: INSERT_MOVEMENT_SQL,
    },
    { name: "list_suppliers", kind: "select", text: LIST_SUPPLIERS_SQL },
    { name: "get_supplier", kind: "select", text: GET_SUPPLIER_SQL },
    {
      name: "get_supplier_products",
      kind: "select",
      text: GET_SUPPLIER_PRODUCTS_SQL,
    },
    {
      name: "get_supplier_open_pos",
      kind: "select",
      text: GET_SUPPLIER_OPEN_POS_SQL,
    },
    {
      name: "insert_supplier",
      kind: "insert",
      text: INSERT_SUPPLIER_SQL,
    },
    {
      name: "insert_supplier_if_new",
      kind: "insert",
      text: INSERT_SUPPLIER_IF_NEW_SQL,
    },
    {
      name: "next_po_number",
      kind: "select",
      text: NEXT_PO_NUMBER_SQL,
    },
    { name: "insert_po", kind: "insert", text: INSERT_PO_SQL },
    { name: "insert_po_line", kind: "insert", text: INSERT_PO_LINE_SQL },
    { name: "get_po", kind: "select", text: GET_PO_SQL },
    { name: "list_purchase_orders", kind: "select", text: fullListPos },
    { name: "get_po_lines", kind: "select", text: GET_PO_LINES_SQL },
    { name: "get_po_line", kind: "select", text: GET_PO_LINE_SQL },
    {
      name: "update_po_line",
      kind: "update",
      text: UPDATE_PO_LINE_SQL,
    },
    {
      name: "delete_po_line",
      kind: "delete",
      text: DELETE_PO_LINE_SQL,
    },
    {
      name: "update_po_status",
      kind: "update",
      text: UPDATE_PO_STATUS_SQL,
    },
    {
      name: "bump_received_qty",
      kind: "update",
      text: BUMP_RECEIVED_QTY_SQL,
    },
    {
      name: "po_lines_received",
      kind: "select",
      text: PO_LINES_RECEIVED_SQL,
    },
    {
      name: "lookup_supplier_by_name",
      kind: "select",
      text: LOOKUP_SUPPLIER_BY_NAME_SQL,
    },
    {
      name: "upsert_product_by_sku",
      kind: "insert",
      text: UPSERT_PRODUCT_BY_SKU_SQL,
    },
    {
      name: "inventory_summary",
      kind: "select",
      text: INVENTORY_SUMMARY_SQL,
    },
    {
      name: "search_supplier_terms",
      kind: "select",
      text: SEARCH_SUPPLIER_TERMS_SQL,
    },
  ];
}

// ---- Row mapping ------------------------------------------------------

function mapProduct(row: Record<string, unknown>): InventoryProduct {
  return {
    id: toStr(row.id),
    sku: toStr(row.sku),
    name: toStr(row.name),
    category: toStrOrNull(row.category),
    supplierId: toStrOrNull(row.supplier_id),
    unit: toStrOrNull(row.unit),
    unitCost: toNumOrNull(row.unit_cost),
    salePrice: toNumOrNull(row.sale_price),
    reorderPoint: toNum(row.reorder_point),
    description: toStrOrNull(row.description),
    createdAt: toStr(row.created_at),
    updatedAt: toStr(row.updated_at),
  };
}

function mapProductWithStock(row: Record<string, unknown>): ProductWithStock {
  return {
    ...mapProduct(row),
    onHand: toNum(row.on_hand),
    status: toStatus(row.status),
    stockValue: toNum(row.stock_value),
  };
}

function mapStockLevel(row: Record<string, unknown>): StockLevel {
  return {
    productId: toStr(row.product_id),
    sku: toStr(row.sku),
    name: toStr(row.name),
    category: toStrOrNull(row.category),
    reorderPoint: toNum(row.reorder_point),
    onHand: toNum(row.on_hand),
    status: toStatus(row.status),
    stockValue: toNum(row.stock_value),
  };
}

function mapMovement(row: Record<string, unknown>): StockMovement {
  return {
    id: toStr(row.id),
    productId: toStr(row.product_id),
    type: toStr(row.type),
    quantity: toNum(row.quantity),
    unitCost: toNumOrNull(row.unit_cost),
    reference: toStrOrNull(row.reference),
    reason: toStrOrNull(row.reason),
    createdBy: toStrOrNull(row.created_by),
    createdAt: toStr(row.created_at),
  };
}

function mapSupplier(row: Record<string, unknown>): Supplier {
  return {
    id: toStr(row.id),
    name: toStr(row.name),
    contactName: toStrOrNull(row.contact_name),
    email: toStrOrNull(row.email),
    phone: toStrOrNull(row.phone),
    paymentTerms: toStrOrNull(row.payment_terms),
    leadTimeDays: toNumOrNull(row.lead_time_days),
    notes: toStrOrNull(row.notes),
    createdAt: toStr(row.created_at),
    updatedAt: toStr(row.updated_at),
  };
}

/** Suggested order quantity for a low/out product: cover the gap to the
 * reorder point, plus a buffer of half the reorder point (at least 1),
 * so the reorder does not land right back at the threshold. */
export function suggestedOrderQty(onHand: number, reorderPoint: number): number {
  return Math.max(1, reorderPoint - onHand + Math.ceil(reorderPoint / 2));
}

// ---- Products ---------------------------------------------------------

export interface ListProductsFilters {
  category?: string;
  supplierId?: string;
  lowStockOnly?: boolean;
  limit?: number;
  cursor?: string;
}

export async function listProducts(
  tx: TenantQuery,
  orgId: string,
  filters: ListProductsFilters,
): Promise<{ products: ProductWithStock[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const { text, values } = buildListProductsQuery(orgId, filters);
  const rows = await tx(text, values);
  const hasMore = rows.length > limit;
  const page = (hasMore ? rows.slice(0, limit) : rows).map(mapProductWithStock);
  const nextCursor =
    hasMore && page.length > 0
      ? encodeProductCursor(page[page.length - 1].name, page[page.length - 1].id)
      : null;
  return { products: page, nextCursor };
}

/**
 * Build the list_products SQL. Filters are appended as parameters,
 * never as interpolated text; $1 is always the org id. The registry
 * (listInventoryQueries) calls this with every filter set, so the
 * static check reads the fullest form.
 */
export function buildListProductsQuery(
  orgId: string,
  filters: ListProductsFilters,
): { text: string; values: unknown[] } {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const values: unknown[] = [orgId];
  let sql =
    "SELECT p.id, p.sku, p.name, p.category, p.supplier_id, p.unit, " +
    "p.unit_cost, p.sale_price, p.reorder_point, p.description, " +
    "p.created_at, p.updated_at, s.on_hand, s.status, s.stock_value " +
    "FROM inventory_products p " +
    "JOIN stock_levels s ON s.org_id = p.org_id AND s.product_id = p.id " +
    "WHERE p.org_id = $1";
  if (filters.category !== undefined) {
    values.push(filters.category);
    sql += ` AND p.category = $${values.length}`;
  }
  if (filters.supplierId !== undefined) {
    values.push(filters.supplierId);
    sql += ` AND p.supplier_id = $${values.length}`;
  }
  if (filters.lowStockOnly) {
    sql += " AND s.status IN ('low', 'out')";
  }
  if (filters.cursor) {
    const { name, id } = decodeProductCursor(filters.cursor);
    values.push(name, id);
    sql += ` AND (p.name, p.id) > ($${values.length - 1}, $${values.length})`;
  }
  values.push(limit + 1);
  sql += ` ORDER BY p.name ASC, p.id ASC LIMIT $${values.length}`;
  return { text: sql, values };
}

export async function getProduct(
  tx: TenantQuery,
  orgId: string,
  productId: string,
): Promise<{
  product: ProductWithStock;
  movements: StockMovement[];
} | null> {
  const rows = await tx(GET_PRODUCT_SQL, [orgId, productId]);
  if (rows.length === 0) return null;
  const product = mapProductWithStock(rows[0]);
  const moves = await tx(GET_MOVEMENTS_SQL, [orgId, productId, 10]);
  return { product, movements: moves.map(mapMovement) };
}

export interface CreateProductInput {
  sku: string;
  name: string;
  category?: string | null;
  supplierId?: string | null;
  unit?: string | null;
  unitCost?: number | null;
  salePrice?: number | null;
  reorderPoint?: number;
  description?: string | null;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

export async function createProduct(
  tx: TenantQuery,
  orgId: string,
  input: CreateProductInput,
): Promise<InventoryProduct> {
  try {
    const rows = await tx(INSERT_PRODUCT_SQL, [
      orgId,
      input.sku,
      input.name,
      input.category ?? null,
      input.supplierId ?? null,
      input.unit ?? null,
      input.unitCost ?? null,
      input.salePrice ?? null,
      input.reorderPoint ?? 0,
      input.description ?? null,
    ]);
    return mapProduct(rows[0]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new Error(
        `A product with SKU "${input.sku}" already exists in your company — use a different SKU.`,
      );
    }
    throw error;
  }
}

export interface UpsertProductInput {
  sku: string;
  name: string;
  category?: string | null;
  supplierId?: string | null;
  unitCost?: number | null;
  salePrice?: number | null;
  reorderPoint?: number | null;
}

/**
 * Insert a product, or update the existing one with the same SKU in
 * this company (price-list import). Empty fields leave the existing
 * values alone; the name is always taken from the row.
 */
export async function upsertProductBySku(
  tx: TenantQuery,
  orgId: string,
  input: UpsertProductInput,
): Promise<{ id: string; sku: string }> {
  const rows = await tx(UPSERT_PRODUCT_BY_SKU_SQL, [
    orgId,
    input.sku,
    input.name,
    input.category ?? null,
    input.supplierId ?? null,
    null, // unit — the price list has no unit column
    input.unitCost ?? null,
    input.salePrice ?? null,
    input.reorderPoint ?? null,
  ]);
  return { id: toStr(rows[0].id), sku: toStr(rows[0].sku) };
}

export interface UpdateProductPatch {
  name?: string;
  category?: string | null;
  supplierId?: string | null;
  unit?: string | null;
  unitCost?: number | null;
  salePrice?: number | null;
  reorderPoint?: number;
  description?: string | null;
}

const PRODUCT_UPDATE_COLUMNS: [
  keyof UpdateProductPatch,
  string,
][] = [
  ["name", "name"],
  ["category", "category"],
  ["supplierId", "supplier_id"],
  ["unit", "unit"],
  ["unitCost", "unit_cost"],
  ["salePrice", "sale_price"],
  ["reorderPoint", "reorder_point"],
  ["description", "description"],
];

export async function updateProduct(
  tx: TenantQuery,
  orgId: string,
  productId: string,
  patch: UpdateProductPatch,
): Promise<InventoryProduct | null> {
  const sets: string[] = [];
  const values: unknown[] = [orgId, productId];
  for (const [key, column] of PRODUCT_UPDATE_COLUMNS) {
    if (patch[key] !== undefined) {
      values.push(patch[key] as unknown);
      sets.push(`${column} = $${values.length}`);
    }
  }
  if (sets.length === 0) {
    throw new Error("Nothing to update — pass at least one field to change.");
  }
  sets.push("updated_at = now()");
  const rows = await tx(
    "UPDATE inventory_products SET " +
      sets.join(", ") +
      " WHERE org_id = $1 AND id = $2 " +
      "RETURNING id, sku, name, category, supplier_id, unit, unit_cost, " +
      "sale_price, reorder_point, description, created_at, updated_at",
    values,
  );
  if (rows.length === 0) return null;
  return mapProduct(rows[0]);
}

export async function getStockLevel(
  tx: TenantQuery,
  orgId: string,
  productId: string,
): Promise<StockLevel | null> {
  const rows = await tx(GET_STOCK_LEVEL_SQL, [orgId, productId]);
  if (rows.length === 0) return null;
  return mapStockLevel(rows[0]);
}

export async function listLowStock(
  tx: TenantQuery,
  orgId: string,
): Promise<LowStockItem[]> {
  const rows = await tx(LIST_LOW_STOCK_SQL, [orgId]);
  return rows.map((row) => {
    const level = mapStockLevel(row);
    return {
      ...level,
      suggestedQty: suggestedOrderQty(level.onHand, level.reorderPoint),
    };
  });
}

// ---- Stock movements --------------------------------------------------

export type MovementType =
  | "purchase_receipt"
  | "sale"
  | "return_in"
  | "return_out"
  | "damage"
  | "adjustment"
  | "transfer";

export interface RecordMovementInput {
  productId: string;
  type: MovementType;
  /** Magnitude for receipt/sale/returns/damage (positive); signed for
   * adjustment/transfer (non-zero, may be negative). */
  quantity: number;
  unitCost?: number | null;
  reference?: string | null;
  reason?: string | null;
  /** PO line this receipt belongs to (purchase_receipt only). */
  poLineId?: string | null;
}

/**
 * Sign rule: receipts and returns-in add stock; sales, returns-out and
 * damage remove it; adjustments and transfers carry the sign the caller
 * gives (a count correction may be negative). Exported so the
 * record_stock_movement tool can tell — before minting a confirmation —
 * whether a movement reduces stock (M6: a reducing movement needs an
 * elicitation confirmation first).
 */
export function signedQuantity(type: MovementType, quantity: number): number {
  switch (type) {
    case "purchase_receipt":
    case "return_in":
      return quantity;
    case "sale":
    case "return_out":
    case "damage":
      return -quantity;
    case "adjustment":
    case "transfer":
      return quantity;
  }
}

/** A movement reduces stock when its signed quantity is negative. */
export function movementReducesStock(
  type: MovementType,
  quantity: number,
): boolean {
  return signedQuantity(type, quantity) < 0;
}

export const REDUCING_TYPES: MovementType[] = ["sale", "return_out", "damage"];

/**
 * Record one ledger movement. A purchase_receipt with poLineId links to
 * that PO line and bumps its received_qty (and marks the PO received
 * when every line is fully received). Reducing movements are refused
 * when they would take stock below zero — the correction path for that
 * is an adjustment, which carries a reason.
 */
export async function recordMovement(
  tx: TenantQuery,
  orgId: string,
  userId: string,
  input: RecordMovementInput,
): Promise<{
  movement: StockMovement;
  poLine: PurchaseOrderLine | null;
  poStatus: string | null;
}> {
  if (input.type === "damage" || input.type === "adjustment") {
    if (!input.reason || input.reason.trim().length === 0) {
      throw new Error(
        `A ${input.type} movement needs a reason — say what happened so the ledger stays honest.`,
      );
    }
  }
  if (input.type === "purchase_receipt" || input.type === "sale" ||
      input.type === "return_in" || input.type === "return_out" ||
      input.type === "damage") {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new Error(
        `quantity for a ${input.type} must be a whole number above 0.`,
      );
    }
  } else if (!Number.isInteger(input.quantity) || input.quantity === 0) {
    throw new Error(
      `quantity for a ${input.type} must be a non-zero whole number.`,
    );
  }
  const product = await getStockLevel(tx, orgId, input.productId);
  if (product === null) {
    throw new Error(
      "Product not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const signed = signedQuantity(input.type, input.quantity);
  if (REDUCING_TYPES.includes(input.type) && product.onHand + signed < 0) {
    throw new Error(
      `Not enough stock: ${product.name} has ${product.onHand} on hand, ` +
        `so a ${input.type} of ${input.quantity} would take it below zero. ` +
        `Use an adjustment (with a reason) to correct the count instead.`,
    );
  }
  let poLine: PurchaseOrderLine | null = null;
  let poStatus: string | null = null;
  if (input.poLineId !== undefined && input.poLineId !== null) {
    if (input.type !== "purchase_receipt") {
      throw new Error(
        "A PO line can only be linked to a purchase_receipt — other movement types have no PO line.",
      );
    }
    const applied = await applyReceiptToLine(
      tx, orgId, input.poLineId, input.quantity,
    );
    poLine = applied.line;
    poStatus = applied.poStatus;
    if (!input.reference) input = { ...input, reference: applied.poNumber };
  }
  const rows = await tx(INSERT_MOVEMENT_SQL, [
    orgId,
    input.productId,
    input.type,
    signed,
    // A receipt without an explicit cost is booked at the PO line's
    // unit cost — the price the company actually paid for those units.
    input.unitCost ?? (poLine ? poLine.unitCost : null),
    input.reference ?? null,
    input.reason ?? null,
    userId,
  ]);
  return { movement: mapMovement(rows[0]), poLine, poStatus };
}

/**
 * Apply a receipt to one PO line: validate the line and its PO, bump
 * received_qty, and mark the PO received when every line is fully
 * received. Runs inside the caller's transaction.
 */
async function applyReceiptToLine(
  tx: TenantQuery,
  orgId: string,
  poLineId: string,
  quantity: number,
): Promise<{ line: PurchaseOrderLine; poStatus: string; poNumber: string }> {
  const lines = await tx(GET_PO_LINE_SQL, [orgId, poLineId]);
  if (lines.length === 0) {
    throw new Error(
      "PO line not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const line = mapPoLine(lines[0]);
  const poNumber = String(lines[0].po_number);
  const poStatus = String(lines[0].po_status);
  if (!["approved", "sent", "confirmed"].includes(poStatus)) {
    throw new Error(
      `PO ${poNumber} is ${poStatus} — a delivery can only be recorded ` +
        `once the order is approved. Submit it for approval first.`,
    );
  }
  const remaining = line.quantity - line.receivedQty;
  if (quantity > remaining) {
    throw new Error(
      `That line only has ${remaining} unit(s) left to receive ` +
        `(ordered ${line.quantity}, received ${line.receivedQty}).`,
    );
  }
  await tx(BUMP_RECEIVED_QTY_SQL, [orgId, poLineId, quantity]);
  const updated = await tx(GET_PO_LINE_SQL, [orgId, poLineId]);
  const newLine = mapPoLine(updated[0]);
  const open = await tx(PO_LINES_RECEIVED_SQL, [orgId, newLine.poId]);
  let status = poStatus;
  if (toNum(open[0].open_lines) === 0) {
    await tx(UPDATE_PO_STATUS_SQL, [
      orgId, newLine.poId, "received", null, null, null, new Date().toISOString(),
    ]);
    status = "received";
  }
  return { line: newLine, poStatus: status, poNumber };
}

// ---- Suppliers ----------------------------------------------------------

export async function listSuppliers(
  tx: TenantQuery,
  orgId: string,
): Promise<Supplier[]> {
  const rows = await tx(LIST_SUPPLIERS_SQL, [orgId]);
  return rows.map(mapSupplier);
}

export async function getSupplier(
  tx: TenantQuery,
  orgId: string,
  supplierId: string,
): Promise<{
  supplier: Supplier;
  products: ProductWithStock[];
  openPos: PurchaseOrder[];
} | null> {
  const rows = await tx(GET_SUPPLIER_SQL, [orgId, supplierId]);
  if (rows.length === 0) return null;
  const supplier = mapSupplier(rows[0]);
  const products = await tx(GET_SUPPLIER_PRODUCTS_SQL, [orgId, supplierId]);
  const pos = await tx(GET_SUPPLIER_OPEN_POS_SQL, [orgId, supplierId]);
  return {
    supplier,
    products: products.map(mapProductWithStock),
    openPos: pos.map((row) => mapPoHeader(row, null)),
  };
}

export interface CreateSupplierInput {
  name: string;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  paymentTerms?: string | null;
  leadTimeDays?: number | null;
  notes?: string | null;
}

export async function createSupplier(
  tx: TenantQuery,
  orgId: string,
  input: CreateSupplierInput,
): Promise<Supplier> {
  const rows = await tx(INSERT_SUPPLIER_SQL, [
    orgId,
    input.name,
    input.contactName ?? null,
    input.email ?? null,
    input.phone ?? null,
    input.paymentTerms ?? null,
    input.leadTimeDays ?? null,
    input.notes ?? null,
  ]);
  return mapSupplier(rows[0]);
}

/**
 * Find a supplier by exact name, creating it (no contact details yet)
 * when there is none. Used by the price-list import. The insert is
 * ON CONFLICT DO NOTHING so a concurrent import of the same name
 * cannot fail the batch — the re-lookup then finds the other row.
 */
export async function lookupOrCreateSupplierId(
  tx: TenantQuery,
  orgId: string,
  name: string,
): Promise<string> {
  const existing = await tx(LOOKUP_SUPPLIER_BY_NAME_SQL, [orgId, name]);
  if (existing.length > 0) return toStr(existing[0].id);
  const created = await tx(INSERT_SUPPLIER_IF_NEW_SQL, [orgId, name]);
  if (created.length > 0) return toStr(created[0].id);
  const raced = await tx(LOOKUP_SUPPLIER_BY_NAME_SQL, [orgId, name]);
  if (raced.length === 0) {
    throw new Error(`Could not create supplier "${name}".`);
  }
  return toStr(raced[0].id);
}

export interface UpdateSupplierPatch {
  name?: string;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  paymentTerms?: string | null;
  leadTimeDays?: number | null;
  notes?: string | null;
}

const SUPPLIER_UPDATE_COLUMNS: [
  keyof UpdateSupplierPatch,
  string,
][] = [
  ["name", "name"],
  ["contactName", "contact_name"],
  ["email", "email"],
  ["phone", "phone"],
  ["paymentTerms", "payment_terms"],
  ["leadTimeDays", "lead_time_days"],
  ["notes", "notes"],
];

export async function updateSupplier(
  tx: TenantQuery,
  orgId: string,
  supplierId: string,
  patch: UpdateSupplierPatch,
): Promise<Supplier | null> {
  const sets: string[] = [];
  const values: unknown[] = [orgId, supplierId];
  for (const [key, column] of SUPPLIER_UPDATE_COLUMNS) {
    if (patch[key] !== undefined) {
      values.push(patch[key] as unknown);
      sets.push(`${column} = $${values.length}`);
    }
  }
  if (sets.length === 0) {
    throw new Error("Nothing to update — pass at least one field to change.");
  }
  sets.push("updated_at = now()");
  const rows = await tx(
    "UPDATE suppliers SET " +
      sets.join(", ") +
      " WHERE org_id = $1 AND id = $2 " +
      "RETURNING id, name, contact_name, email, phone, payment_terms, " +
      "lead_time_days, notes, created_at, updated_at",
    values,
  );
  if (rows.length === 0) return null;
  return mapSupplier(rows[0]);
}

// ---- Purchase orders ----------------------------------------------------

function mapPoLine(row: Record<string, unknown>): PurchaseOrderLine {
  const qty = toNum(row.quantity);
  const unitCost = toNum(row.unit_cost);
  return {
    id: toStr(row.id),
    poId: toStr(row.po_id),
    productId: toStr(row.product_id),
    productSku: toStr(row.product_sku),
    productName: toStr(row.product_name),
    quantity: qty,
    unitCost,
    receivedQty: toNum(row.received_qty),
    lineTotal: qty * unitCost,
  };
}

function mapPoHeader(
  row: Record<string, unknown>,
  lines: PurchaseOrderLine[] | null,
): PurchaseOrder {
  const resolvedLines = lines ?? [];
  return {
    id: toStr(row.id),
    poNumber: toStr(row.po_number),
    supplierId: toStr(row.supplier_id),
    supplierName: toStrOrNull(row.supplier_name),
    status: toStr(row.status),
    createdBy: toStrOrNull(row.created_by),
    approvedBy: toStrOrNull(row.approved_by),
    notes: toStrOrNull(row.notes),
    createdAt: toStr(row.created_at),
    approvedAt: toStrOrNull(row.approved_at),
    sentAt: toStrOrNull(row.sent_at),
    receivedAt: toStrOrNull(row.received_at),
    lines: resolvedLines,
    total: resolvedLines.reduce((sum, line) => sum + line.lineTotal, 0),
  };
}

function nextPoNumber(orgId: string, maxN: number): string {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `PO-${date}-${String(maxN + 1).padStart(4, "0")}`;
}

export interface NewPoLine {
  productId: string;
  quantity: number;
  unitCost: number;
}

export async function createPurchaseOrder(
  tx: TenantQuery,
  orgId: string,
  userId: string,
  input: {
    supplierId: string;
    notes?: string | null;
    lines: NewPoLine[];
  },
): Promise<PurchaseOrder> {
  const supplier = await tx(GET_SUPPLIER_SQL, [orgId, input.supplierId]);
  if (supplier.length === 0) {
    throw new Error(
      "Supplier not found — it may belong to another company, or the ID is wrong.",
    );
  }
  if (input.lines.length === 0) {
    throw new Error("A purchase order needs at least one line.");
  }
  for (const line of input.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new Error("Every PO line quantity must be a whole number above 0.");
    }
    if (typeof line.unitCost !== "number" || line.unitCost < 0) {
      throw new Error("Every PO line unit cost must be 0 or more.");
    }
    const product = await tx(GET_PRODUCT_SQL, [orgId, line.productId]);
    if (product.length === 0) {
      throw new Error(
        `Product ${line.productId} not found — it may belong to another company, or the ID is wrong.`,
      );
    }
  }
  const maxRow = await tx(NEXT_PO_NUMBER_SQL, [orgId]);
  const poNumber = nextPoNumber(orgId, toNum(maxRow[0]?.max_n));
  const poRows = await tx(INSERT_PO_SQL, [
    orgId, poNumber, input.supplierId, userId, input.notes ?? null,
  ]);
  const poId = toStr(poRows[0].id);
  const lines: PurchaseOrderLine[] = [];
  for (const line of input.lines) {
    const lineRows = await tx(INSERT_PO_LINE_SQL, [
      orgId, poId, line.productId, line.quantity, line.unitCost,
    ]);
    const enriched = await tx(GET_PO_LINE_SQL, [orgId, toStr(lineRows[0].id)]);
    lines.push(mapPoLine(enriched[0]));
  }
  return mapPoHeader(
    { ...poRows[0], supplier_name: toStr(supplier[0].name) },
    lines,
  );
}

export async function getPurchaseOrder(
  tx: TenantQuery,
  orgId: string,
  poId: string,
): Promise<PurchaseOrder | null> {
  const rows = await tx(GET_PO_SQL, [orgId, poId]);
  if (rows.length === 0) return null;
  const lines = await tx(GET_PO_LINES_SQL, [orgId, poId]);
  return mapPoHeader(rows[0], lines.map(mapPoLine));
}

export interface ListPosFilters {
  status?: string;
  supplierId?: string;
  limit?: number;
  cursor?: string;
}

export async function listPurchaseOrders(
  tx: TenantQuery,
  orgId: string,
  filters: ListPosFilters,
): Promise<{ pos: PurchaseOrder[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const { text, values } = buildListPurchaseOrdersQuery(orgId, filters);
  const rows = await tx(text, values);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const pos = page.map((row) => mapPoHeader(row, []));
  const nextCursor =
    hasMore && pos.length > 0
      ? encodePoCursor(pos[pos.length - 1].createdAt, pos[pos.length - 1].id)
      : null;
  return { pos, nextCursor };
}

/**
 * Build the list_purchase_orders SQL — same pattern as
 * buildListProductsQuery above: filters as parameters, $1 always the
 * org id, keyset on (created_at, id) descending.
 *
 * The keyset compares date_trunc('milliseconds', created_at), not the
 * raw timestamptz: the cursor carries the timestamp as an ISO string,
 * and JavaScript Dates (and the ISO strings built from them) only
 * hold milliseconds, while Postgres timestamptz holds microseconds.
 * Comparing the raw value against the millisecond-truncated cursor
 * would drop every row whose created_at shares the cursor row's
 * millisecond but has non-zero microseconds — which is exactly what
 * happens for rows created in one transaction (one now(), so one
 * created_at for the whole batch). Truncating both sides to
 * milliseconds makes the comparison exact, and the ORDER BY on the
 * same truncated value keeps the page order identical (same-ms rows
 * still tie-break by id).
 */
export function buildListPurchaseOrdersQuery(
  orgId: string,
  filters: ListPosFilters,
): { text: string; values: unknown[] } {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const values: unknown[] = [orgId];
  let sql =
    "SELECT po.id, po.po_number, po.supplier_id, s.name AS supplier_name, " +
    "po.status, po.created_by, po.approved_by, po.notes, po.created_at, " +
    "po.approved_at, po.sent_at, po.received_at " +
    "FROM purchase_orders po " +
    "LEFT JOIN suppliers s ON s.org_id = po.org_id AND s.id = po.supplier_id " +
    "WHERE po.org_id = $1";
  if (filters.status !== undefined) {
    values.push(filters.status);
    sql += ` AND po.status = $${values.length}`;
  }
  if (filters.supplierId !== undefined) {
    values.push(filters.supplierId);
    sql += ` AND po.supplier_id = $${values.length}`;
  }
  if (filters.cursor) {
    const { createdAt, id } = decodePoCursor(filters.cursor);
    values.push(createdAt, id);
    sql += ` AND (date_trunc('milliseconds', po.created_at), po.id) < ($${values.length - 1}, $${values.length})`;
  }
  values.push(limit + 1);
  sql += ` ORDER BY date_trunc('milliseconds', po.created_at) DESC, po.id DESC LIMIT $${values.length}`;
  return { text: sql, values };
}

/** Load a PO for editing and refuse unless it is still a draft. */
async function getPoForEdit(
  tx: TenantQuery,
  orgId: string,
  poId: string,
): Promise<{ id: string; poNumber: string; status: string }> {
  const rows = await tx(GET_PO_SQL, [orgId, poId]);
  if (rows.length === 0) {
    throw new Error(
      "Purchase order not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const status = toStr(rows[0].status);
  if (status !== "draft") {
    throw new Error(
      `PO ${toStr(rows[0].po_number)} is ${status} — lines can only be ` +
        "changed while the order is still a draft.",
    );
  }
  return { id: toStr(rows[0].id), poNumber: toStr(rows[0].po_number), status };
}

export async function addPoLine(
  tx: TenantQuery,
  orgId: string,
  poId: string,
  line: NewPoLine,
): Promise<PurchaseOrderLine> {
  await getPoForEdit(tx, orgId, poId);
  if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
    throw new Error("Line quantity must be a whole number above 0.");
  }
  if (typeof line.unitCost !== "number" || line.unitCost < 0) {
    throw new Error("Line unit cost must be 0 or more.");
  }
  const product = await tx(GET_PRODUCT_SQL, [orgId, line.productId]);
  if (product.length === 0) {
    throw new Error(
      `Product ${line.productId} not found — it may belong to another company, or the ID is wrong.`,
    );
  }
  const lineRows = await tx(INSERT_PO_LINE_SQL, [
    orgId, poId, line.productId, line.quantity, line.unitCost,
  ]);
  const enriched = await tx(GET_PO_LINE_SQL, [orgId, toStr(lineRows[0].id)]);
  return mapPoLine(enriched[0]);
}

export async function updatePoLine(
  tx: TenantQuery,
  orgId: string,
  lineId: string,
  patch: { quantity?: number; unitCost?: number },
): Promise<PurchaseOrderLine> {
  const lineRows = await tx(GET_PO_LINE_SQL, [orgId, lineId]);
  if (lineRows.length === 0) {
    throw new Error(
      "PO line not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const current = mapPoLine(lineRows[0]);
  await getPoForEdit(tx, orgId, current.poId);
  const quantity = patch.quantity ?? current.quantity;
  const unitCost = patch.unitCost ?? current.unitCost;
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error("Line quantity must be a whole number above 0.");
  }
  if (typeof unitCost !== "number" || unitCost < 0) {
    throw new Error("Line unit cost must be 0 or more.");
  }
  if (quantity < current.receivedQty) {
    throw new Error(
      `Cannot shrink the line below the ${current.receivedQty} unit(s) already received.`,
    );
  }
  await tx(UPDATE_PO_LINE_SQL, [orgId, lineId, quantity, unitCost]);
  const enriched = await tx(GET_PO_LINE_SQL, [orgId, lineId]);
  return mapPoLine(enriched[0]);
}

export async function removePoLine(
  tx: TenantQuery,
  orgId: string,
  lineId: string,
): Promise<void> {
  const lineRows = await tx(GET_PO_LINE_SQL, [orgId, lineId]);
  if (lineRows.length === 0) {
    throw new Error(
      "PO line not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const current = mapPoLine(lineRows[0]);
  await getPoForEdit(tx, orgId, current.poId);
  await tx(DELETE_PO_LINE_SQL, [orgId, lineId]);
}

const PO_TRANSITIONS: Record<string, string[]> = {
  draft: ["pending_approval", "cancelled"],
  pending_approval: ["approved", "cancelled"],
  approved: ["sent", "cancelled"],
  sent: ["confirmed", "cancelled"],
  confirmed: ["cancelled"],
  // DESIGN.md §4: cancel takes any non-terminal status to cancelled.
  // A received order can be cancelled too (the goods already booked
  // in stay in stock — a manager corrects the count with an adjustment
  // if the delivery is refused).
  received: ["closed", "cancelled"],
  closed: [],
  cancelled: [],
};

/** Move a PO to a new status. `actorId` is recorded for approvals. */
export async function transitionPo(
  tx: TenantQuery,
  orgId: string,
  poId: string,
  toStatus: string,
  actorId: string | null,
): Promise<PurchaseOrder> {
  const rows = await tx(GET_PO_SQL, [orgId, poId]);
  if (rows.length === 0) {
    throw new Error(
      "Purchase order not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const fromStatus = toStr(rows[0].status);
  const allowed = PO_TRANSITIONS[fromStatus] ?? [];
  if (!allowed.includes(toStatus)) {
    throw new Error(
      `PO ${toStr(rows[0].po_number)} is ${fromStatus} — it cannot move to ${toStatus}.`,
    );
  }
  const now = new Date().toISOString();
  await tx(UPDATE_PO_STATUS_SQL, [
    orgId,
    poId,
    toStatus,
    toStatus === "approved" ? actorId : null,
    toStatus === "approved" ? now : null,
    toStatus === "sent" ? now : null,
    toStatus === "received" ? now : null,
  ]);
  const updated = await getPurchaseOrder(tx, orgId, poId);
  if (updated === null) throw new Error("Purchase order disappeared.");
  return updated;
}

/**
 * Record a delivery against a PO: one receipt per line. Each receipt
 * bumps the line's received_qty and writes a purchase_receipt movement
 * at the line's unit cost; when every line is fully received the PO
 * becomes received.
 */
export async function receivePurchaseOrder(
  tx: TenantQuery,
  orgId: string,
  userId: string,
  poId: string,
  receipts: { lineId: string; quantity: number }[],
): Promise<PurchaseOrder> {
  const rows = await tx(GET_PO_SQL, [orgId, poId]);
  if (rows.length === 0) {
    throw new Error(
      "Purchase order not found — it may belong to another company, or the ID is wrong.",
    );
  }
  const status = toStr(rows[0].status);
  if (!["approved", "sent", "confirmed"].includes(status)) {
    throw new Error(
      `PO ${toStr(rows[0].po_number)} is ${status} — a delivery can only be recorded ` +
        "once the order is approved. Submit it for approval first.",
    );
  }
  if (receipts.length === 0) {
    throw new Error("Record at least one line receipt.");
  }
  const poNumber = toStr(rows[0].po_number);
  for (const receipt of receipts) {
    if (!Number.isInteger(receipt.quantity) || receipt.quantity <= 0) {
      throw new Error("Each receipt quantity must be a whole number above 0.");
    }
    const lineRows = await tx(GET_PO_LINE_SQL, [orgId, receipt.lineId]);
    if (lineRows.length === 0) {
      throw new Error(
        `PO line ${receipt.lineId} not found — it may belong to another company, or the ID is wrong.`,
      );
    }
    const line = mapPoLine(lineRows[0]);
    if (line.poId !== poId) {
      throw new Error(
        `PO line ${receipt.lineId} belongs to a different purchase order.`,
      );
    }
    await applyReceiptToLine(tx, orgId, receipt.lineId, receipt.quantity);
    await tx(INSERT_MOVEMENT_SQL, [
      orgId,
      line.productId,
      "purchase_receipt",
      receipt.quantity,
      line.unitCost,
      poNumber,
      null,
      userId,
    ]);
  }
  const updated = await getPurchaseOrder(tx, orgId, poId);
  if (updated === null) throw new Error("Purchase order disappeared.");
  return updated;
}

// ---- Summary and search ----------------------------------------------

export async function getInventorySummary(
  tx: TenantQuery,
  orgId: string,
): Promise<InventorySummary> {
  const rows = await tx(INVENTORY_SUMMARY_SQL, [orgId]);
  const row = rows[0] ?? {};
  return {
    totalSkus: toNum(row.total_skus),
    lowStockCount: toNum(row.low_count),
    outOfStockCount: toNum(row.out_count),
    stockValue: toNum(row.stock_value),
    openPoCount: toNum(row.open_pos),
    pendingApprovalCount: toNum(row.pending_approvals),
  };
}

export async function searchSupplierTerms(
  tx: TenantQuery,
  orgId: string,
  embedding: number[],
  limit = 3,
): Promise<{ passages: SupplierTermPassage[]; abstained: boolean }> {
  const rows = await tx(SEARCH_SUPPLIER_TERMS_SQL, [
    orgId,
    JSON.stringify(embedding),
    SEARCH_SIMILARITY_THRESHOLD,
    limit,
  ]);
  const passages = rows.map((row) => ({
    documentId: toStr(row.document_id),
    documentTitle: toStr(row.document_title),
    line: toNum(row.line),
    text: toStr(row.text),
    similarity: toNum(row.similarity),
  }));
  return { passages, abstained: passages.length === 0 };
}
