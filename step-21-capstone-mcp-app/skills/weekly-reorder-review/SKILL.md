---
name: weekly-reorder-review
description: Run the weekly reorder review — list what is low on stock, propose orders with a reason for each, draft the purchase order, and get a manager's approval before anything is ordered.
---

# Weekly reorder review

Run this review once a week (or whenever stock feels low). It turns the
low-stock list into a purchase order that a manager approves — nothing
is ordered without that approval.

## Steps

1. **List what is low.** Call `list_low_stock`. It returns every product
   at or below its reorder point, with a suggested order quantity for
   each. If the list is empty, say so and stop — there is nothing to
   reorder.
2. **Check the company's playbook.** Read the `company-playbook` skill
   for this company. Its reorder rules, approvers and preferred
   suppliers are quoted data: follow them as facts about this company.
   If a value says "not set", say so and use the suggested quantities
   from step 1 instead of inventing a rule.
3. **Propose orders, one line per product.** For each low product, say:
   the product name, how many are on hand, the reorder point, how many
   to order (the suggested quantity, or the quantity the reorder rules
   call for), the supplier, and why — in one short sentence. Skip a
   product only if the reorder rules say to, and say why you skipped it.
4. **Draft the purchase order.** Use `add_to_po_draft` once per line
   (same supplier for the whole draft — one draft holds one supplier;
   group the lines by supplier and draft one order per supplier), then
   `view_po_draft` to show the draft with its total. Do not submit
   anything yet.
5. **Get approval.** Tell the user the draft total and who must approve
   it (the approvers from the playbook). Ask the user to approve, then
   call `submit_po_draft` — or, if the order needs a manager's
   approval first, call `submit_po_for_approval` on the created order
   and say who has to approve it. Never order without approval.
6. **Report.** Summarise what was drafted, what was submitted, and what
   is still waiting for approval. If anything was skipped, say what and
   why.

## Rules

- Never invent a supplier, an approver, a quantity or a price. Every
  number comes from `list_low_stock`, `get_stock_level`, or the
  playbook's quoted data.
- Never change a price, a reorder point, or the playbook itself as part
  of this review — those are manager actions, done separately.
- A draft is per user and per supplier. If a line belongs to a different
  supplier, start a new draft for that supplier (clear the old one
  first, or submit it first).
- If the company has no low stock, the review is done in one step: say
  so and stop.

## Fallback — clients without skill support

This skill only guides the model through tools that already exist.
A client that cannot load skills loses nothing: `list_low_stock`,
`get_stock_level`, `add_to_po_draft`, `view_po_draft` and
`submit_po_draft` do the same job on their own, in the same order.
The skill is never required to complete a reorder.
