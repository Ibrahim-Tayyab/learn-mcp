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
| `src/index.ts` | The Worker entrypoint. Creates the `McpServer` once, registers all 31 tools, wires logging, serves `/mcp`. |
| `src/neon.ts` | The Neon connection: `queryNeon`, `queryClient`, tenant SQL, Hyperdrive resolution. The only module besides the tenant router that touches the database driver. |
| `src/tenant-router.ts` | The step-7 tenant router: dedicated-company databases, transactions, tenant re-checks. |
| `src/tenant.ts` | Resolving the tenant (company, user, role, tier) from the verified token, once per request. |
| `src/logging.ts` | Structured JSON logging and custom spans. The only place that writes log lines. |
| `src/search.ts`, `src/csv.ts`, `src/imports.ts`, `src/reports.ts`, `src/events.ts`, `src/skills.ts`, `src/catalog.ts`, `src/workflows.ts`, `src/user-state.ts`, `src/durable-objects.ts`, `src/billing.ts`, `src/stripe.ts`, `src/company-usage.ts` | One system each: semantic search, CSV parsing, bulk imports, report Workflows, event subscriptions, skills, the product catalogue, Workflow helpers, per-user state, Durable Objects, plans + the per-call plan check, Stripe Checkout + webhook, and the per-company usage counter. They reach the database only through `src/neon.ts` or the tenant router. |
| `src/widgets.ts`, `src/widgets.generated.ts` | The MCP Apps widget definitions and the bundled widget code (generated — do not edit by hand). Step 20: seven widgets; each carries a `description` that tells the model when to show it and when another widget fits better. |
| `widgets/src/library/` | Step 19: the composable widget library — KpiCard, Table, Chart, Form, Report. Widgets are thin wrappers over it: they read one tool result, map it onto library props, and own the host connection. Library components take props only (no tool calls, no host access) and never use `dangerouslySetInnerHTML` — untrusted text is data, never markup (step-16 rule, enforced by `scripts/check-architecture.sh`). |
| `INTENTS.md` | Step 19: the 10-intent map (intent → tools / skill / widgets), with the design decisions (Q1–Q4) recorded. |
| `db/`, `migrations/` | The Neon schema and its migrations. Step 20 adds migration 016 (plans + billing: the plans table, per-company plan columns on tenants, the two Stripe tables, and the two narrow owner-executed lookup functions for the webhook). |
| `test/` | Vitest tests in the Workers runtime. Step 19 adds `test/dashboard.test.ts` (intent map + 20-prompt agreement, no Neon needed). Step 20 adds `test/billing.test.ts` (the README's 8 billing tests + webhook signature tests, real Neon). |
| `evals/` | The eval prompt set (`prompts.json`, 32 prompts — step 20 adds get_my_plan + upgrade_plan), the retrieval question set, and the step-19 dashboard set (`dashboard-prompts.json`, 20 prompts). |
| `scripts/` | `embed.mjs`, `eval-retrieval.mjs`, `eval-prompts.mjs`, `check-architecture.sh`. |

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
