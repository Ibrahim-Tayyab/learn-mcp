// Widget registry for Step 21 (src/widgets.ts).
//
// The React widgets are built by scripts/build-widgets.mjs into
// src/widgets.generated.ts (self-contained HTML, ext-apps runtime
// inlined). This module is the Worker's only view of them: it maps a
// widget name to its resource URI and its HTML, and fails loudly at
// build/deploy time if the generated file is missing — a deploy
// without widgets must never ship silently. The sales widgets
// (orders table, sales chart, order form, report task status, plan
// card, draft order) were removed with the sales tools; the five
// widgets below are the inventory screens (M4). The kpi-card URI is
// UNCHANGED — the model already knows it, and a rename would break
// tool descriptions that reference it. Each widget carries a
// `description` that helps the model choose when to show it — and
// when to pick another one instead.

import { WIDGET_HTML } from "./widgets.generated";

/** Re-exported for tests: the exact bytes the server serves. */
export { WIDGET_HTML };

/** The MIME type hosts require for an MCP App resource. */
export const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

export interface WidgetDef {
  /** Tool the widget renders for. */
  tool: string;
  /** The ui:// resource URI the tool's _meta points at. */
  uri: string;
  /** Human-readable title, shown by the host. */
  title: string;
  /** When to show this widget — and when to pick another one instead. */
  description: string;
}

export const WIDGETS: WidgetDef[] = [
  {
    tool: "list_products",
    uri: "ui://stockroom/stock-table",
    title: "Stock table",
    description:
      "A product table: name, SKU, category, supplier, on hand, reorder point, status (OK / Low / Out) and stock value, with low and out-of-stock rows highlighted. Show it when the user asks to see the stock — 'show me the stock', 'what's low', 'how much of X do we have'. For one product's stock use get_stock_level instead (a number needs no table); for what to reorder use list_low_stock (reorder form).",
  },
  {
    tool: "list_low_stock",
    uri: "ui://stockroom/reorder-form",
    title: "Reorder low stock",
    description:
      "A reorder form: every low-stock product with its suggested order quantity, editable quantities and unit costs, grouped by supplier, submitting to a draft purchase order. Show it when the user asks what to order — 'what should I order', 'make a reorder', 'we're running low'. For the full stock list use list_products (stock table) instead.",
  },
  {
    tool: "get_purchase_order",
    uri: "ui://stockroom/purchase-order-card",
    title: "Purchase order",
    description:
      "One purchase order: number, supplier, status and total, lines with ordered/received quantities, and the actions its status allows (submit, approve, send, record delivery, cancel — manager-only ones are server-enforced). Show it when the user asks about one order — 'show PO-2026-001', 'what's the status of the order to X'. For a list of orders use list_purchase_orders (plain text) instead.",
  },
  {
    tool: "get_inventory_summary",
    uri: "ui://stockroom/kpi-dashboard",
    title: "Stockroom overview",
    description:
      "The stockroom overview: six KPI cards (total SKUs, low-stock count, out-of-stock count, stock value, open POs, orders pending approval) plus the low-stock list. Show it when the user asks how the stockroom is doing — 'how's the stockroom doing', 'give me the overview'. For the stock table use list_products; for the reorder form use list_low_stock.",
  },
  {
    tool: "get_import_status",
    uri: "ui://stockroom/kpi-card",
    title: "Import status",
    description:
      "Three KPI cards for a bulk import: rows done, rows failed, and percent complete, with failure reasons. Show it when the user asks how a bulk import is going.",
  },
];

export function widgetHtml(uri: string): string {
  const name = uri.split("/").pop();
  const html = name ? WIDGET_HTML[name] : undefined;
  if (!html) {
    throw new Error(
      `No widget HTML for ${uri} — run \`npm run build:widgets\` first.`,
    );
  }
  return html;
}

/** All widget resource URIs, for resources/list. */
export function widgetUris(): string[] {
  return WIDGETS.map((w) => w.uri);
}
