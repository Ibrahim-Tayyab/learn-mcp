---
name: monthly-sales-review
description: Prepare the monthly sales review for your company — pull the sales totals and the recent orders, show them with the widgets, and write a short narrative summary with recommendations.
---

# Monthly sales review

Prepare the monthly sales review for the company you are helping. Work
through the steps in order. Do not invent numbers: every figure in the
summary must come from a tool result.

## 1. Pull the totals

Call `get_sales_summary` with `groupBy: "month"` for the year under
review (default: the current year). This shows the sales chart widget:
one bar per month, with revenue and order count. Note the total revenue
and the best and worst months.

Then call `get_sales_summary` with `groupBy: "product"` (limit 5) and
with `groupBy: "customer"` (limit 5). These show the top products by
revenue and the best customers by total spent.

## 2. Look at the recent orders

Call `list_orders` with no filters (newest first, one page). This shows
the orders table widget. Page through it only if the summary needs more
than the first page — the totals already cover the whole period.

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
