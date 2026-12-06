// Widget registry for Steps 09–20 (src/widgets.ts).
//
// The seven React widgets are built by scripts/build-widgets.mjs
// into src/widgets.generated.ts (self-contained HTML, ext-apps
// runtime inlined). This module is the Worker's only view of them:
// it maps a widget name to its resource URI and its HTML, and fails
// loudly at build/deploy time if the generated file is missing — a
// deploy without widgets must never ship silently.
//
// Step 19: the four step-09/14 widget URIs are UNCHANGED — the model
// already knows them, and a rename would break tool descriptions
// that reference them. The two new widgets (kpi-card, draft-order)
// are added beside them. Each widget carries a `description` that
// helps the model choose between widgets: when to show this one,
// and when another widget fits better.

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
    tool: "list_orders",
    uri: "ui://stockroom/orders-table",
    title: "Orders table",
    description:
      "A table of order rows (date, customer, status, lines, total) with paging. Show it when the user asks to see or browse orders. For a single number use the KPI card; for a comparison across months, products or customers use the sales chart.",
  },
  {
    tool: "get_sales_summary",
    uri: "ui://stockroom/sales-chart",
    title: "Sales chart",
    description:
      "Bars comparing revenue across months, products or customers, with total revenue and order count as text. Show it when the user asks for totals or a comparison. For a row list use the orders table; for a single progress figure use the KPI card.",
  },
  {
    tool: "create_order",
    uri: "ui://stockroom/order-form",
    title: "New order form",
    description:
      "A form to place a new order: pick a customer and products, then submit. Show it only when the user asks to create or place an order. To review lines already added, use the draft order table instead.",
  },
  {
    tool: "get_report_status",
    uri: "ui://stockroom/task-status",
    title: "Report task status",
    description:
      "A report run: its status and current step, a refresh button, and its totals by month, product and customer when published. Show it when the user asks whether a sales report is ready. For a background import's progress use the KPI card.",
  },
  {
    tool: "get_import_status",
    uri: "ui://stockroom/kpi-card",
    title: "Import status",
    description:
      "Three KPI cards for a bulk import: rows done, rows failed, and percent complete, with failure reasons. Show it when the user asks how a bulk import is going. For a sales comparison use the sales chart; for order rows use the orders table.",
  },
  {
    tool: "view_draft",
    uri: "ui://stockroom/draft-order",
    title: "Draft order",
    description:
      "A table of the draft order's lines (product, quantity) for one customer. Show it when the user asks what is in their draft order. To place a new order from scratch use the order form; to submit the draft, the user asks in chat.",
  },
  {
    tool: "get_my_plan",
    uri: "ui://stockroom/plan-card",
    title: "Your plan",
    description:
      "Three KPI cards for the company's plan: calls used this month, calls remaining, and usage percent, with the plan name, the renewal date and the upgrade link. Show it when the user asks about their plan, their usage, or how to upgrade. For a background import's progress use the KPI card; for a sales comparison use the sales chart.",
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
