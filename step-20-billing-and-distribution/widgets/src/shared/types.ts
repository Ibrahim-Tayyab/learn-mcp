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

/** The view_draft tool result (Step 19: rendered by the Table library). */
export interface DraftOrderResult {
  customerId: string | null;
  items: { productId: string; quantity: number }[];
  lineCount: number;
  summary: string;
}

/** Step 20 — the get_my_plan result, as the plan-card widget reads it.
 * Mirrors GetMyPlanOutput in src/index.ts (the structuredContent the
 * tool returns). upgradeUrl is null when no upgrade link is configured
 * (no Stripe account yet) — the widget then says so instead of
 * pointing at a dead link. */
export interface GetMyPlanResult {
  planId: "free" | "pro" | "team";
  planName: string;
  planStatus: "active" | "canceled";
  monthlyToolCalls: number;
  priceCents: number;
  usedThisMonth: number;
  remaining: number;
  usageMonth: string;
  renewalDate: string;
  upgradeUrl: string | null;
  summary: string;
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
