# Step 19 — Intent-to-UI map: 10 intents

The dashboard has no menus. Each intent below is a plain-language
request, the tool(s) that serve it, the skill step that covers it,
and the widget combination the model should produce. The model
chooses from the tool descriptions and the widget descriptions in
`src/widgets.ts` — the map is the design record, not a second
definition: if a prompt in `evals/dashboard-prompts.json` disagrees
with the code, the prompt is wrong (see `npm run evals`, part (a)).

Feeds: Neon data (`get_sales_summary`, `list_orders`,
`search_sales_policy`), the draft order in the caller's Durable
Object (`view_draft`), queue import status (`get_import_status`),
Workflow report runs (`get_report_status`). Every intent is scoped
to the caller's company by the same tenant module as every other
tool — a widget never receives another company's rows.

## The ten intents

| # | User asks | Tool(s) | Skill | Widget(s) |
| --- | --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `get_sales_summary` groupBy month, year 2026 | monthly-sales-review §1 | Chart (`sales-chart`) — the quarter is read from the monthly bars; the chart caption carries the KPI numbers (total revenue, order count) |
| 2 | "Show me my recent orders" | `list_orders` | monthly-sales-review §2 | Table (`orders-table`) |
| 3 | "What's in my draft order?" | `view_draft` (DO) | monthly-sales-review §2b | Table (`draft-order`) — product IDs only, no names/prices invented |
| 4 | "Start a new order for customer X" | `create_order` | — (write, not a review) | Form (`order-form`) |
| 5 | "Is my sales report ready?" | `get_report_status` (Workflow) | monthly-sales-review §2b | Report (`task-status`) |
| 6 | "What's the status of my bulk import?" | `get_import_status` (queue) | monthly-sales-review §2b | KPI card (`kpi-card`): rows done, rows failed, % complete |
| 7 | "Top products this month" | `get_sales_summary` groupBy product, limit 5 | monthly-sales-review §1 | Chart (`sales-chart`) |
| 8 | "Who are our best customers?" | `get_sales_summary` groupBy customer, limit 5 | monthly-sales-review §1 | Chart (`sales-chart`) |
| 9 | "What is our discount policy?" | `search_sales_policy` | monthly-sales-review §2b | **None** — cited plain text; a widget would add nothing to a quoted rule |
| 10 | "Compare this month with last month" | `get_sales_summary` groupBy month ×2 (this year + last year, or two months' rows) | monthly-sales-review §1 | Chart (`sales-chart`) — one call per period, totals compared in text |

## Widget library (composable components)

`widgets/src/library/` — KpiCard, Table, Chart, Form, Report, with
consistent props and theming (`widgets/src/shared/styles.css`,
host light/dark). The six `ui://` widgets are thin wrappers over
them; see `src/widgets.ts` for each widget's choosing description.

| Library component | Used by | Shows |
| --- | --- | --- |
| KpiCard | `kpi-card` | One number + label + optional delta |
| Table | `orders-table`, `draft-order` | Rows with columns as props |
| Chart | `sales-chart` | Labelled bars over one series |
| Form | `order-form` | Data entry (title, fields, submit, messages) |
| Report | `task-status` | Report run: status, step, totals, approval state |

## Design decisions (DESIGN.md Q1–Q4)

- **Q1 — final ten intents.** The proposed list is confirmed with
  two substitutions, both recorded here rather than silently made:
  - Intent 8 was proposed as "Which customers owe us the most?" —
    substituted with "Who are our best customers?". The server has
    no receivables data; `get_sales_summary` groupBy customer
    returns total spent, and presenting that as an amount owed would
    be an invented debt. The skill now says this explicitly.
  - Intent 9 was proposed as `search_sales_policy` + Report (cited)
    — changed to **no widget**. A policy answer is three cited
    passages of text; a Report widget renders Workflow totals, which
    a policy answer does not have. Forcing a widget onto it would be
    widget over-use, which the eval now tests for.
- **Q2 — widget URI renames.** None. The four step-09/14 URIs
  (`orders-table`, `sales-chart`, `order-form`, `task-status`) are
  unchanged; the two new URIs (`kpi-card`, `draft-order`) are added
  beside them. No tool description references a renamed URI.
- **Q3 — missing tool?** None added. Every intent is served by an
  existing tool; the two new widgets attach to existing tools
  (`get_import_status`, `view_draft`) by changing their registration
  from `registerTool` to `registerAppTool`. No new tool was needed,
  so none was added.
- **Q4 — retrieval threshold.** Inherited from step 08, not retuned.
  Intent 9's citation behaviour follows the shipped search.
- **Known limit — quarters.** There is no quarter argument on
  `get_sales_summary`: intent 1 reads the last three months off the
  monthly chart. A fixed dashboard would have a quarter picker; here
  the model does the reading. If a quarter filter is ever added to
  the tool, intent 1's expected arguments change with it.
- **Known limit — KPI card is not a separate tool.** Intent 1's KPI
  numbers (total revenue, order count) travel in the chart's caption,
  not in a KPI-card widget: one tool points at one widget, so the
  combination is Chart + KPI numbers in text, not two widgets side
  by side. A true multi-widget dashboard (KPI cards above a chart in
  one screen) needs either a dashboard tool or a host that composes
  widgets — neither exists in MCP Apps today.

## Evaluation

`evals/dashboard-prompts.json`: the 10 intents × 2 phrasings
(manager voice + staff voice) = 20 prompts, each with expected tool
+ widget. Prompts 9a/9b expect **no widget** (see intent 9).
Validated keyless by `npm run evals` part (a); the Claude choice-only
run (part (b)) and the live read-only run (part (c)) need keys, and
the Claude + ChatGPT walk-through is human-only (parent browser
tasks) — results go in `evals/results.json` when run.
