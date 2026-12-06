# Step 20 — Cross-client test plan

Run end-to-end against **staging first** (`https://learn-mcp-step-20-staging.caruseibu.workers.dev`),
then again against **prod** after the manual approval. One column per
client: **claude.ai**, **Claude Desktop**, **ChatGPT**. Mark each cell
pass/fail with the date + who ran it. A fail in any client blocks the
prod release for that item.

Connect the staging server as a custom connector / plugin in each
client first (OAuth sign-up → consent → Allow). Use the staging test
account, never the prod account, for the staging run.

## Client differences to expect (do not file as bugs unless they differ from this)

- **Tasks (step 14):** the Tasks column is BLANK for every client —
  no client lists Tasks support yet. `start_sales_report` + `approve_report`
  + `get_report_status` must work through the plain two-call fallback
  (start → `waiting_approval` → approve with the confirmation word).
  Do not expect a Tasks UI.
- **Events (step 15):** Events are BLANK for all Claude clients and
  **webhook-only for ChatGPT**. `subscribe_to_events` /
  `list_recent_events` must work as tools; do not expect a live event
  stream UI in any client.
- **Skills (step 10):** skills are served per company; the model
  should pick the right skill for sales questions. If it does not,
  that is a prompt/skill issue, not a client bug — record it.
- **Widgets (step 09):** each widget tool must render its `ui://`
  screen in the client. ChatGPT and Claude render widgets
  differently; layout differences are expected, missing widgets are not.

## Checklist — every tool, every client

| # | Tool | claude.ai | Desktop | ChatGPT | Notes |
|---|------|-----------|---------|---------|-------|
| 1 | list_orders (default page 20, filters) | | | | |
| 2 | get_sales_summary | | | | |
| 3 | create_order (confirm flow) | | | | |
| 4 | find_products | | | | |
| 5 | list_catalog (widget-only) | | | | Must render orders UI, not text |
| 6 | describe_schema | | | | |
| 7 | answer_business_question | | | | Retrieval: cites or abstains |
| 8 | search_sales_policy | | | | |
| 9 | add_policy_document | | | | |
| 10 | add_to_draft | | | | Draft in DO, per user |
| 11 | view_draft | | | | |
| 12 | submit_draft | | | | Creates a real order |
| 13 | clear_draft (confirm flow) | | | | Tampered seal → -32602 |
| 14 | bulk_import_orders (CSV) | | | | 2 done / 2 failed with reasons |
| 15 | get_import_status | | | | |
| 16 | start_sales_report | | | | → waiting_approval |
| 17 | approve_report (right word) | | | | → published |
| 18 | approve_report (wrong word) | | | | Refused, still waiting |
| 19 | get_report_status | | | | Own run only; other's run → not found |
| 20 | list_company_members | | | | |
| 21 | list_my_companies | | | | |
| 22 | invite_member | | | | Audit log row for inviter's org only |
| 23 | remove_member | | | | Removal takes effect next call |
| 24 | get_company_settings | | | | |
| 25 | update_company_settings (currency) | | | | EUR setting sticks |
| 26 | update_company_playbook | | | | |
| 27 | subscribe_to_events | | | | |
| 28 | unsubscribe_from_events | | | | |
| 29 | list_recent_events | | | | |
| 30 | get_my_plan | | | | Plan card widget |
| 31 | upgrade_plan | | | | URL elicitation to Checkout; no Stripe account yet — expect 'not configured' |

## Checklist — every widget, every client

| Widget | claude.ai | Desktop | ChatGPT |
|--------|-----------|---------|---------|
| ui://stockroom/orders-table | | | |
| ui://stockroom/sales-chart | | | |
| ui://stockroom/order-form | | | |
| ui://stockroom/task-status | | | |
| ui://stockroom/kpi-card | | | |
| ui://stockroom/draft-order | | | |
| ui://stockroom/plan-card | | | |

## Checklist — tenancy, every client

- [ ] Second company/user sees 0 of the first company's orders
  (`list_orders` empty, `get_sales_summary` empty).
- [ ] Cross-company `get_report_status` → not found.
- [ ] Cross-company invite audit rows: 0 for the other org.
- [ ] A removed member's next call is refused.
- [ ] Plans and usage are per company: a second company's `get_my_plan` shows its own usage, never the first company's.
- [ ] At the limit, a call is refused with the recoverable limit message + upgrade link, and `get_my_plan` still works.

## Checklist — environments

- [ ] Staging and prod return different data (no shared tenant data).
- [ ] Staging settings change does not appear in prod.
- [ ] Unauthenticated POST /mcp → 401 on staging and prod.
- [ ] GET / shows the step-20 server name/version on both.

## Results

| Run | Date | Client | Result | Notes |
|-----|------|--------|--------|-------|
| Staging | — | — | — | Not run yet |
| Prod | — | — | — | Not run yet |
