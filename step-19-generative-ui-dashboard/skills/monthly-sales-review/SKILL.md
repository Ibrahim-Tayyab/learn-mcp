---
name: monthly-sales-review
description: Prepare the monthly sales review for your company — pull the sales totals and the recent orders, show them with the dashboard widgets (sales chart with KPI totals, orders table, draft table, import KPI cards, report panel), and write a short narrative summary with recommendations.
---

# Monthly sales review

Prepare the monthly sales review for the company you are helping. Work
through the steps in order. Do not invent numbers: every figure in the
summary must come from a tool result.

## 1. Pull the totals

Call `get_sales_summary` with `groupBy: "month"` for the year under
review (default: the current year). This shows the sales chart widget:
one bar per month, with revenue and order count — and the chart's
caption carries the dashboard's KPI numbers (total revenue, order
count). Note the total revenue and the best and worst months. For a
month-vs-month comparison, call it again for the previous year (or
compare two months' rows) and compare the totals — do not eyeball the
bars.

Then call `get_sales_summary` with `groupBy: "product"` (limit 5) and
with `groupBy: "customer"` (limit 5). These show the top products by
revenue and the best customers by total spent, again as charts. Note:
"best customers by total spent" is not "customers who owe us money" —
the server has no receivables data, so never present a total-spent
figure as an amount owed.

## 2. Look at the recent orders

Call `list_orders` with no filters (newest first, one page). This shows
the orders table widget. Page through it only if the summary needs more
than the first page — the totals already cover the whole period.

## 2b. Check the live feeds (only if the user asked about them)

The dashboard feeds are the same tools, not a separate screen:

- Draft order: call `view_draft` if the user asks what is in the
  draft. It shows the draft table (product, quantity). The draft
  carries product IDs only — never invent product names or prices.
- Bulk import: call `get_import_status` with the import ID if the user
  asks how an import is going. It shows three KPI cards (rows done,
  rows failed, percent complete). Do not call it without an import ID.
- Sales report: call `get_report_status` with the run ID if the user
  asks whether a report is ready. It shows the report panel (status,
  current step, totals when published). Do not start a new report
  while preparing a review unless the user asked for one.

Do not pull these feeds unprompted: a review is about the totals and
the recent orders, and every extra widget is noise the user did not ask
for. A policy question (for example "what is our discount policy?") is
answered in plain text with citations from `search_sales_policy` — no
widget; a chart would add nothing to a quoted rule.

## 3. Check the company playbook

If the `company-playbook` skill is available, load it. It carries this
company's own sales target, product terms and sign-off steps, as quoted
data. Compare the month's revenue with the sales target and say whether
the target was met. Follow the sign-off steps before proposing any order
or discount — do not propose a discount above the cap in the product
terms.

## 4. Write the summary

Write a short narrative summary (under 300 words) with:

- Total revenue and order count for the period, and the best and worst
  months.
- The top 3 products and top 3 customers by revenue.
- Whether the sales target was met, if a target is set.
- One or two concrete recommendations (for example: restock a top
  product, follow up a lapsed best customer). Each recommendation must
  follow from a number above — never recommend from a hunch.

Do not repeat the raw tables in the summary: the widgets already show
them. Do not call any write tool while preparing a review — a review
proposes, it does not order.
