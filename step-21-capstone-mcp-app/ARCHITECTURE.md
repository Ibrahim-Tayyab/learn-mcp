# Step 17: Architecture — Testing and Observability

> Architecture is the control. When coding agents write most of the code,
> nobody reads every line, so the learner governs the shape of the server
> instead (book lesson 15.10). This file is the shape. The rules below are
> the boundaries of the Stockroom server; `scripts/check-architecture.sh`
> is the machine-readable form of the ones a script can check, and CI runs
> it on every push. **Never change a rule and the code it governs in the
> same change** — change the rule first (in this file and the script, with
> a reason), then the code in a separate change.

## Map of the server

| Folder / file | What lives there |
| --- | --- |
| `src/index.ts` | The Worker entrypoint. Creates the `McpServer` once, registers all 41 tools (31 inventory tools + the 10 kept from the M1 clean base), wires logging, serves `/mcp`. Step 21 (M5) added the 4 purchase-order draft tools (`add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft`). |
| `src/neon.ts` | The Neon connection: `queryNeon`, `queryClient`, tenant SQL, Hyperdrive resolution. The only module besides the tenant router that touches the database driver. |
| `src/tenant-router.ts` | The step-7 tenant router: dedicated-company databases, transactions, tenant re-checks. |
| `src/tenant.ts` | Resolving the tenant (company, user, role, tier) from the verified token, once per request. |
| `src/logging.ts` | Structured JSON logging and custom spans. The only place that writes log lines. |
| `src/search.ts`, `src/csv.ts`, `src/imports.ts`, `src/inventory.ts`, `src/events.ts`, `src/skills.ts`, `src/user-state.ts`, `src/audit.ts`, `src/auth.ts`, `src/cimd-fetch.ts`, `src/company-events.ts`, `src/company-usage.ts`, `src/embed.ts`, `src/pages.ts`, `src/playbook.ts`, `src/request-state.ts`, `src/settings.ts` | One system each: semantic search, CSV parsing, bulk imports, the inventory data layer (all inventory SQL, fixed and tenant-scoped — step 21 M3), event subscriptions, skills, per-user state (PO draft + rate limit), the audit log, Better Auth, client metadata documents, the kept (unused) company-events queue, the kept (NOT wired for Inventory billing) usage counter, embeddings, MCP Apps pages, the company playbook, sealed elicitation state, and company settings. They reach the database only through `src/neon.ts` or the tenant router. Removed in M1 and NOT present: `billing.ts`, `stripe.ts` (no plans, no Stripe for Inventory), `reports.ts`, `workflows.ts` (no report Workflow), `catalog.ts` (no list_catalog), `durable-objects.ts` (the DO classes live in `user-state.ts` and `company-usage.ts`). |
| `src/widgets.ts`, `src/widgets.generated.ts` | The MCP Apps widget definitions and the bundled widget code (generated — do not edit by hand). Step 21 (M4): five widgets (StockTable, ReorderForm, PurchaseOrderCard, KpiDashboard, import-status KpiCard); each carries a `description` that tells the model when to show it and when another widget fits better. |
| `widgets/src/library/` | Step 19: the composable widget library — KpiCard, Table, Chart, Form, Report. Widgets are thin wrappers over it: they read one tool result, map it onto library props, and own the host connection. Library components take props only (no tool calls, no host access) and never use `dangerouslySetInnerHTML` — untrusted text is data, never markup (step-16 rule, enforced by `scripts/check-architecture.sh`). |
| `INTENTS.md` | Step 21 (M4): the inventory intent map (intent → tools / widgets), with the design decisions (Q1–Q4) recorded. |
| `db/`, `migrations/` | The Neon schema and its migrations. Migrations 000–015 are carried over from step 20 (migration 016, plans + billing, is NOT applied to the capstone branch). Step 21 adds 017 (inventory schema: suppliers, inventory_products, stock_movements, purchase_orders, purchase_order_lines, stock_levels view), 018 (supplier documents + passages for search), 019 (user-id columns are TEXT; suppliers unique by name per company — M3 fix), 020 (inventory playbook fields on company_settings — M5). |
| `test/` | Vitest tests in the Workers runtime. Step 21: `inventory.test.ts` (the inventory tools end to end), `supplier-terms.test.ts` + `search.test.ts` (supplier-terms search + retrieval), `po-draft.test.ts` (the PO-draft DO), `imports.test.ts` (CSV import + DLQ), `skills.test.ts` (weekly-reorder-review + company playbook), `widgets.test.ts` (the 5 widgets), `logging.test.ts` (structured logs + spans), `rate-limit.test.ts` (M7: the 20-writes/min gate, R10), `security.test.ts` (injection, demotion, audit), `production.test.ts` (RLS data matrix), `tenancy/isolation.test.ts` (cross-tenant suite), `auth.test.ts`, `cimd-fetch.test.ts`. |
| `evals/` | The eval prompt sets (step 21 M7): `inventory-prompts.json` (25 prompts — the curated eval, each with expected tool + widget), `prompts.json` (41 prompts, one per tool), `dashboard-prompts.json` (16 prompts — the 8 intents in INTENTS.md × manager/staff phrasing), and the retrieval question sets `retrieval.json` + `retrieval-supplier-terms.json` (12 supplier-terms questions, 6 per company). |
| `scripts/` | `embed.mjs` + `ai-embed.mjs`, `eval-retrieval.mjs`, `eval-prompts.mjs` (part (a) validates the prompt sets against the tool catalogue; parts (b)/(c) need keys — see the script header), `check-architecture.sh`, `check-wrangler-jsonc.mjs`, `migrate.mjs`, `build-widgets.mjs`, `build-skills.mjs`. |

## The boundaries

### R1 — The database driver lives in two files only

`pg` is imported only by `src/neon.ts` and `src/tenant-router.ts`.
Every other module reaches Neon through `queryNeon` / `queryClient`
(`src/neon.ts`) or the tenant router. Tools never import the driver, so
a tool can never open its own connection, bypass the tenant, or hold a
connection string.

### R2 — Connections are created in two places only

`new Client` appears only in `src/neon.ts` (`queryNeon`, one client per
query); `new Pool` appears only in `src/tenant-router.ts` (one
single-client pool per dedicated company database). Nothing else creates
a connection, so connection settings (Hyperdrive, pool size, timeouts)
have exactly two places to change.

### R3 — Tenant scoping and transactions live in the tenant module only

`set_config('app.tenant_id', …)`, `BEGIN`, `COMMIT` and `ROLLBACK`
appear only in `src/neon.ts` and `src/tenant-router.ts`. The company
comes only from the verified token, resolved once per request by
`src/tenant.ts`; no tool, resource or prompt ever takes a company or
user ID as input. Membership and role are re-checked against the
database on every request, so removal or demotion takes effect on the
next call.

### R4 — Every database query passes through `queryClient`

`queryClient` (`src/neon.ts`) is the choke point: `queryNeon` calls it
once per query and the tenant router calls it once per statement inside
a transaction, so every database access is covered exactly once. That is
where the `db.query` span is recorded (see `OBSERVABILITY.md`). Raw
`client.query` appears only inside `queryClient` and in the tenant
router's transaction control (`BEGIN` / `SET_TENANT_SQL` / `COMMIT` /
`ROLLBACK`). No other file issues a query.

### R5 — Structured logging goes through `src/logging.ts` only

`console.log` appears nowhere in `src/` except `src/logging.ts`
(generated widget bundles excluded). That is the one place that emits
structured JSON log lines (`logEvent`, `withToolLogging`, `withSpan`).
`console.error` is reserved for short error lines in `catch` blocks
(startup, queue sends, dropped Neon clients) and never carries
structured data, arguments, row contents, personal data, secrets, SQL
text or queue bodies. See `OBSERVABILITY.md` for what is and is not
logged.

### R6 — `any` only with a comment explaining why

TypeScript is strict, and `any` is allowed only in two places, each
with a comment saying why:

- `src/index.ts` — the `server.registerTool` re-typing seam. The
  wrapper is deliberately schema-agnostic (it must accept every tool's
  zod schema), so the method is re-typed through a cast.
- `src/logging.ts` — the `withToolLogging` generic. The handler type is
  carried by `T` and never inspected, so the wrapper takes
  `(...args: any[]) => Promise<any>`.

Anywhere else, `any` is a failure. If a new seam genuinely needs it,
add the comment first, then the `any` — and say why in `NOTES.md`.

### R7 — Steps are self-contained

No file in `src/` imports from another step folder (no `../` imports).
Each step is a copy of the previous step's code, and a learner must be
able to `cd` into any step and run it on its own. Shared code is copied,
never imported across steps.

### R8 — Tools are registered in one place

`registerTool` and `registerAppTool` are called only in `src/index.ts`,
and the `McpServer` is created once there. The logging wrapper replaces
`server.registerTool` right after the server is created, so every tool —
including the widget tools, whose `registerAppTool` delegates to
`registerTool` internally — is logged by construction. A new tool gets
logging for free; there is no per-tool wiring to forget.

### R9 — Secrets never live in code (human-checked)

Connection strings, tokens and keys come from `.dev.vars` (local),
`wrangler secret put` (deployed) or Hyperdrive — never from a file that
is committed, and never from a string literal in `src/`. The check script
cannot prove a string is not a secret; reviewers check this by hand, and
`.gitignore` keeps `.dev.vars` and `.wrangler/` out of the repo.

### R10 — New tables and new background work (human-checked)

- Every new business table gets row-level security forced on, with
  `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`,
  and a connector role without `BYPASSRLS`. Audit checks query through
  the connector role, never the owner (the owner bypasses RLS).
- Every queue message, Workflow run, task and event carries the tenant
  envelope (`orgId`, `userId`, `requestId`), and the handler re-checks
  the user's current membership and role right before each consequential
  action. If the right is gone, it stops, records a clear reason and
  does nothing.
- Every queue consumer write is idempotent (delivery is at-least-once),
  with a dead-letter queue for repeated failures.

## Fallbacks — what works when a client lacks an extension (step 21 M5)

The server never requires a client to support an extension. Each extra
degrades to plain tools that already exist:

- **Skills.** The shared `weekly-reorder-review` skill only guides the
  model through tools that already exist (`list_low_stock` →
  `get_stock_level` → `add_to_po_draft` → `view_po_draft` →
  `submit_po_draft` → approval). A client that cannot load skills loses
  nothing: the same tools, called in the same order, do the same job.
  The skill is never required to complete a reorder. The per-company
  `company-playbook` skill is data the admin wrote (quoted, never
  instructions); a client without skill support simply does not see it,
  and the tools still enforce the same rules (manager-only approval,
  draft-only line edits).
- **Search by meaning.** `search_supplier_terms` is the semantic path;
  the keyword fallback is `find_products` (by name/SKU), which exists
  alongside it. When nothing is close enough the semantic tool
  abstains (`abstained: true`) instead of returning the closest wrong
  passage — the model then falls back to the keyword search or asks
  the user, rather than acting on a wrong citation.
- **Durable Objects and Queues.** The PO draft (UserState object) and
  the bulk import (Queues + DLQ) are server-side: they need no client
  support at all. A client that cannot do anything special still gets
  the same behaviour — the import tool returns the import ID
  immediately and `get_import_status` reports progress, so the model
  never has to wait on the queue; a failed batch lands in the DLQ, its
  rows are marked failed with a reason, and later imports are not
  blocked.
- **Widgets.** A client that cannot render MCP Apps still gets the same
  data as structured tool results; the widget is a view over the tool
  result, never the only way to read it.

## What the check script enforces — and what it cannot catch

`scripts/check-architecture.sh` enforces R1–R8 and the folder layout.
It prints one line per failure — rule, file and line — and exits non-zero
on any failure. It runs in CI on every push to `staging/main`.

It **cannot** catch:

- Whether a justifying comment for an `any` is actually a good reason
  (it checks only that `any` appears in the two allowed files).
- Whether a new table has RLS and policies (R10), or a new background
  handler re-checks membership (R10) — those need a human reading the
  migration and the handler.
- Whether a new tool's description and schema are clear to the model.
- Whether a secret has been pasted into a string literal (R9).
- Whether a new module respects the spirit of a boundary while passing
  its letter — for example, reaching the database through a new helper
  that itself imports `pg` (the script does catch that helper, because
  any `pg` import outside the two allowed files fails R1 — but a helper
  that smuggles a client out of `neon.ts` through a new export would not
  be caught).

When a rule needs to change, change this file and the script first, in
one change, with the reason written here — then change the code in a
separate change.
