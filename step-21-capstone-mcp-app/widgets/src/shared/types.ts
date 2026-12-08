// Shared types for the Step 13 widgets: the exact structured
// outputs of the tools they render (see src/index.ts). Numbers may
// arrive as strings (pg NUMERIC) — widgets coerce with asNumber().

export interface OrderRow {
  order_id: string;
  order_date: string;
  status: string;
  customer_id: string;
  customer_name: string;
  line_count: string | number;
  total: string | number;
}

export interface ListOrdersResult {
  orders: OrderRow[];
  nextCursor: string | null;
  rowCount: number;
  summary: string;
}

export interface SalesSummaryResult {
  groupBy: string;
  rows: Record<string, unknown>[];
  rowCount: number;
  totals: { revenue: number | null; orders: number | null };
  summary: string;
}

export interface CatalogCustomer {
  customer_id: string;
  name: string;
  email: string;
  city: string | null;
}

export interface CatalogProduct {
  product_id: string;
  name: string;
  current_price: string | number;
}

export interface CatalogResult {
  customers: CatalogCustomer[];
  products: CatalogProduct[];
  customerCount: number;
  productCount: number;
  truncated: boolean;
  summary: string;
}

export interface CreateOrderResult {
  orderId: string;
  orderDate: string;
  status: string;
  customerId: string;
  customerName: string;
  lineCount: number;
  total: string;
  summary: string;
}

export interface ReportTotalsRow {
  key: string;
  orders: number | string;
  revenue: number | string;
}

export interface GetReportStatusResult {
  runId: string;
  year: number | null;
  name: string | null;
  state: string;
  currentStep: string;
  error: string | null;
  refusedReason: string | null;
  finished: boolean;
  published: boolean;
  totals: {
    grand: { orders: number | string; revenue: number | string };
    byMonth: ReportTotalsRow[];
    byProduct: ReportTotalsRow[];
    byCustomer: ReportTotalsRow[];
  } | null;
  summary: string;
}

/** The get_import_status tool result (Step 19: rendered by KpiCard). */
export interface GetImportStatusResult {
  importId: string;
  name: string | null;
  status: "pending" | "processing" | "done" | "refused";
  totalRows: number;
  doneRows: number;
  failedRows: number;
  finished: boolean;
  failures: { rowNumber: number; reason: string }[];
  failureCount: number;
  summary: string;
}

/** Step 21 (M4) — the inventory tool results the widgets render.
 * Each mirrors its Output schema in src/index.ts (the
 * structuredContent the tool returns). Numbers may arrive as strings
 * (pg NUMERIC) — widgets coerce with asNumber(). */

export type StockStatus = "ok" | "low" | "out";

export interface ProductWithStock {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  supplierId: string | null;
  unit: string | null;
  unitCost: string | number | null;
  salePrice: string | number | null;
  reorderPoint: string | number;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  onHand: string | number;
  status: StockStatus;
  stockValue: string | number;
}

export interface ListProductsResult {
  products: ProductWithStock[];
  nextCursor: string | null;
  summary: string;
}

export interface LowStockItem {
  productId: string;
  sku: string;
  name: string;
  category: string | null;
  reorderPoint: string | number;
  onHand: string | number;
  status: StockStatus;
  stockValue: string | number;
  suggestedQty: string | number;
}

export interface ListLowStockResult {
  items: LowStockItem[];
  count: number;
  summary: string;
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

export interface ListSuppliersResult {
  suppliers: Supplier[];
  count: number;
  summary: string;
}

export interface PoLine {
  id: string;
  poId: string;
  productId: string;
  productSku: string;
  productName: string;
  quantity: string | number;
  unitCost: string | number;
  receivedQty: string | number;
  lineTotal: string | number;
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
  lines: PoLine[];
  total: string | number;
}

export interface GetPurchaseOrderResult {
  purchaseOrder: PurchaseOrder;
  summary: string;
}

export interface GetInventorySummaryResult {
  totalSkus: number;
  lowStockCount: number;
  outOfStockCount: number;
  stockValue: string | number;
  openPoCount: number;
  pendingApprovalCount: number;
  summary: string;
}

export interface ListMyCompaniesResult {
  companies: {
    orgId: string;
    orgName: string;
    role: string;
    isActive: boolean;
  }[];
  count: number;
}

/** Coerce a pg value (string NUMERIC or number) to a finite number. */
export function asNumber(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}

/** Format a number as a plain amount with two decimals. */
export function asMoney(value: unknown): string {
  return asNumber(value).toFixed(2);
}
