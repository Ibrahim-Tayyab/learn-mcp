// Widget registry for Steps 09–14 (src/widgets.ts).
//
// The four React widgets are built by scripts/build-widgets.mjs
// into src/widgets.generated.ts (self-contained HTML, ext-apps
// runtime inlined). This module is the Worker's only view of them:
// it maps a widget name to its resource URI and its HTML, and fails
// loudly at build/deploy time if the generated file is missing — a
// deploy without widgets must never ship silently.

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
}

export const WIDGETS: WidgetDef[] = [
  {
    tool: "list_orders",
    uri: "ui://stockroom/orders-table",
    title: "Orders table",
  },
  {
    tool: "get_sales_summary",
    uri: "ui://stockroom/sales-chart",
    title: "Sales chart",
  },
  {
    tool: "create_order",
    uri: "ui://stockroom/order-form",
    title: "New order form",
  },
  {
    tool: "get_report_status",
    uri: "ui://stockroom/task-status",
    title: "Report task status",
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
