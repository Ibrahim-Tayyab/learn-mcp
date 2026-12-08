# Step 21 — Intent-to-UI map: inventory intents

The inventory screens have no menus. Each intent below is a
plain-language request, the tool(s) that serve it, and the widget the
model should produce. The model chooses from the tool descriptions
and the widget descriptions in `src/widgets.ts` — the map is the
design record, not a second definition: if a prompt in
`evals/inventory-prompts.json` disagrees with the code, the prompt is
wrong (see `npm run evals`, part (a); the inventory prompt set lands
in M7).

Feeds: Neon data (`list_products`, `list_low_stock`,
`get_purchase_order`, `get_inventory_summary`, `get_import_status`),
supplier-terms search (`search_supplier_terms`). Every intent is
scoped to the caller's company by the same tenant module as every
other tool — a widget never receives another company's rows.

## The eight intents

| # | User asks | Tool(s) | Widget(s) |
| --- | --- | --- | --- |
| 1 | "Show me the stock" | `list_products` | StockTable (`stock-table`) — name, SKU, category, supplier, on hand, reorder point, status, stock value; low/out rows highlighted |
| 2 | "What's low / what should I order?" | `list_low_stock` | ReorderForm (`reorder-form`) — low-stock items with suggested quantities, editable quantities and unit costs, grouped by supplier, submitting to a draft PO |
| 3 | "Show PO-2026-001" / "what's the status of the order to X?" | `get_purchase_order` | PurchaseOrderCard (`purchase-order-card`) — header, lines with ordered/received quantities, and the actions its status allows |
| 4 | "How's the stockroom doing?" / "give me the overview" | `get_inventory_summary` | KpiDashboard (`kpi-dashboard`) — six KPI cards plus the low-stock list |
| 5 | "What's the status of my bulk import?" | `get_import_status` (queue) | KPI card (`kpi-card`): rows done, rows failed, % complete |
| 6 | "What are the supplier's payment terms?" | `search_supplier_terms` | **None** — cited plain text; a widget would add nothing to quoted passages |
| 7 | "How much of X do we have?" | `get_stock_level` | **None** — one number, plain text; the table (intent 1) is for lists, not single numbers |
| 8 | "Record the delivery" / "approve this order" | `receive_purchase_order`, `approve_purchase_order` (and submit/send/cancel) | **None** — actions, not screens; the PurchaseOrderCard (intent 3) offers them in context, and the tools enforce the manager gate server-side |

## Widget library (composable components)

`widgets/src/library/` — KpiCard, Table, Chart, Form, Report, with
consistent props and theming (`widgets/src/shared/styles.css`,
host light/dark). The five `ui://` widgets are thin wrappers over
them; see `src/widgets.ts` for each widget's choosing description.

| Library component | Used by | Shows |
| --- | --- | --- |
| KpiCard | `kpi-card`, `kpi-dashboard` | One number + label + optional delta |
| Table | `stock-table`, `purchase-order-card`, `kpi-dashboard` | Rows with columns as props |
| Form | `reorder-form` | Data entry (title, fields, submit, messages) |
| Chart | — (no inventory widget uses it) | Labelled bars over one series |
| Report | — (no inventory widget uses it) | Report run: status, step, totals, approval state |

## Design decisions (DESIGN.md Q1–Q4)

- **Q1 — the reorder form enriches its own data.** A low-stock item
  carries no supplier and no unit cost, and a purchase order needs
  both — so the widget makes two extra read-only calls in the
  caller's own company (`list_products` with `lowStockOnly`, and
  `list_suppliers`) and groups the items by supplier. The
  alternative — extending the M3 `list_low_stock` output — was
  rejected: the M3 tool outputs are frozen, and the widget can get
  what it needs without changing a shipped tool. Items with no
  supplier are listed as not orderable, never silently dropped.
- **Q2 — widget URIs.** Four new URIs (`stock-table`,
  `reorder-form`, `purchase-order-card`, `kpi-dashboard`); the
  `kpi-card` URI is unchanged. No tool description references a
  renamed URI.
- **Q3 — missing tool?** None added. Every intent is served by an
  existing tool; the four new widgets attach to existing tools
  (`list_products`, `list_low_stock`, `get_purchase_order`,
  `get_inventory_summary`) by changing their registration from
  `registerTool` to `registerAppTool`. No new tool was needed, so
  none was added.
- **Q4 — role-gating in the PO card.** The widget hides
  manager-only actions only when it *knows* the caller is staff
  (`list_my_companies`, definitive for a single-company caller).
  When the role is unknown the buttons stay visible and the server
  refuses staff with a clear error, which the widget shows. Approve
  and cancel need a confirmation form, which the host shows in chat
  — the widget cannot type the confirmation word for the user, so it
  tells the user where to confirm and refreshes from the tool result
  when the action completes.
- **Known limit — no single-product widget.** `get_product` (one
  product + stock + recent movements) and `get_stock_level` (one
  number) have no widget; both are plain text. A single-product card
  would be a sixth inventory widget if the client asks for one.
- **Known limit — the dashboard's low-stock list is a second call.**
  `get_inventory_summary` carries no list, so the KpiDashboard
  widget calls `list_low_stock` itself after the summary arrives.
  One tool points at one widget, so the combination is summary +
  list in one screen via the widget's own call — not two widgets
  side by side.

## Evaluation

`evals/inventory-prompts.json` (M7): 25 prompts, each with expected
tool + widget. Intents 6 and 7 expect **no widget** (see the table).
The step-19 dashboard prompt set (`evals/dashboard-prompts.json`)
was removed with the sales dashboard in M1; nothing in it applies
to Inventory.
