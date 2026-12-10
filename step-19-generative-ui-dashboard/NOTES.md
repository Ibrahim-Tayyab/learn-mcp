# Step 19: Generative UI Dashboard — NOTES

> **Live /mcp URL:** https://learn-mcp-step-19-staging.caruseibu.workers.dev/mcp

> Stockroom's ask: Stockroom's customers' managers don't want to learn
> a dashboard. They want to ask "how did we do last quarter?" and get
> the right screen. This is the feature Stockroom will sell on.

**STATUS: LOCAL BUILD DONE — live work NOT started: Neon branches,
D1 deletions, Hyperdrive configs, deploys, the 20-prompt eval in
Claude + ChatGPT and the screenshots all wait on the parent (see
Blockers). Do not commit/tag/push this step before the live
verification.**

## What was built (local)

- Copy of step 18 per AGENTS.md "Copying a step": only source +
  config files; skipped the upstream README.md (kept), NOTES.md,
  node_modules, .wrangler, dist, .dev.vars, .d1-backups. Renamed
  step-18 → step-19 everywhere (Worker `learn-mcp-step-19`,
  package/server name, `BETTER_AUTH_URL`, queue/Workflow names, D1/KV
  names). Local dev port 8806 (step 18 used 8804).
  `compatibility_date` 2026-12-05 (UTC day of creation — the build
  ran Dec 6 ~03:00 PKT, which is Dec 5 22:00 UTC. The build task
  said 2026-12-06 UTC, but that is the PKT date, not the UTC date:
  miniflare rejects it outright (`ERR_FUTURE_COMPATIBILITY_DATE`),
  and AGENTS.md says a local date ahead of UTC is rejected. Step 18
  used 2026-12-05 for the same reason.)
- No new migration: step 19 is widgets + intent mapping, not schema.
  Migrations 000–015 inherited from step 18. No migration 016 was
  needed, so none was added.
- `wrangler.jsonc`: same three-environment shape as step 18 (top
  level = local dev, staging + production named envs), all resource
  names step-19, all staging/prod resource IDs TODO placeholders —
  they do not exist yet. Step 18's D1/KV/Hyperdrive IDs were removed,
  never reused. The step-17-lesson comment about Hyperdrive-after-
  phase-a still applies; `check-wrangler-jsonc.mjs` now guards
  against step-18 IDs instead of step-17 IDs.
- `.dev.vars` created locally from `.dev.vars.example` with fresh
  generated secrets (git-ignored, never committed). The NEON_URL
  value line was DELETED from it (step-17 lesson: a placeholder
  connection string crashes tier resolution; the real URL is passed
  as a shell env var for tests/phase-a).

### Widget library — `widgets/src/library/`

Five composable components with consistent props and theming
(`widgets/src/shared/styles.css`, host light/dark), each with a
when-to-use / when-not-to-use note in its header comment:

- `KpiCard` — one number + label + optional delta.
- `Table` — columns as props, not hard-coded orders.
- `Chart` — labelled bars over one series, totals as text caption.
- `Form` — submit shell (title, fields as children, submit button,
  error/success messages).
- `Report` — a report run: status, current step, totals by month /
  product / customer, approval state, reason when refused/failed.

The four step-09/14 widgets were refactored onto the library and
are now thin wrappers (tool result → library props + host
connection): OrdersTable → Table, SalesChart → Chart, OrderForm →
Form, TaskStatus → Report. Two new widgets were added:
`kpi-card` (`ui://stockroom/kpi-card`, from `get_import_status`:
rows done / rows failed / % complete) and `draft-order`
(`ui://stockroom/draft-order`, from `view_draft`: draft lines as a
table). No `ui://` URI was renamed (DESIGN.md Q2): the four existing
URIs are unchanged, so no tool description references a renamed URI.
Each widget in `src/widgets.ts` now carries a `description` that
helps the model choose between widgets, and `src/index.ts` serves
that description as the resource description.

### Intents — `INTENTS.md`

10 example intents mapped to tools / skill / widgets, with the
design decisions (Q1–Q4) recorded. Feeds: Neon data, the DO draft,
queue import status, Workflow report runs — every intent scoped to
the caller's company. Two substitutions from the proposed list:
intent 8 "which customers owe us the most?" → "who are our best
customers?" (no receivables data — total spent is not an amount
owed); intent 9's widget → **none** (a cited policy answer needs no
widget). No new tool was added: every intent is served by an
existing tool (Q3). `view_draft` and `get_import_status` changed
from `registerTool` to `registerAppTool` (7 widget tools now, 22
plain tools, 29 total — count unchanged). Tool descriptions updated
for `get_sales_summary` (quarter/month-vs-month reading, KPI totals
in the caption), `view_draft`, `get_import_status`,
`get_report_status`.

### Skill — `monthly-sales-review`

Updated (§1 KPI totals + month-vs-month, §2b live feeds: draft /
import / report only when the user asked about them, policy
questions answered as cited text with no widget, "best customers"
is not "customers who owe us").

### Evaluation — `evals/dashboard-prompts.json`

20 realistic prompts: the 10 intents × 2 phrasings (manager voice +
staff voice), each with expected tool + widget. Prompts 9a/9b expect
**no widget**, so the eval catches widget over-use. `npm run evals`
part (a) now validates both `prompts.json` (30) and
`dashboard-prompts.json` (20) against the tool catalogue parsed
from `src/index.ts`. `evals/prompts.json` was updated for the two
widget changes (`draft-view` → draft-order, `import-status` →
kpi-card).

### Tests

- `test/dashboard.test.ts` (new, no Neon needed): the 10 intents
  map to their tools/widgets via tools/list, and the 20 dashboard
  prompts agree with the catalogue (exactly 2 expect no widget;
  all 6 widget URIs exercised).
- `test/widgets.test.ts`: six widget tools, resources/list = 6
  widgets + 2 skills. `test/tasks.test.ts`: resources/list = 8
  (6 widgets + 2 skills). `OBSERVABILITY.md`: 7 widget tools.
- `ARCHITECTURE.md`: map updated (library, INTENTS.md, dashboard
  eval set, no new migration). `scripts/check-architecture.sh`:
  layout now requires `widgets/src/library/`, `INTENTS.md`,
  `evals/dashboard-prompts.json`, and fails on any
  `dangerouslySetInnerHTML` in `widgets/src` (step-16
  untrusted-text rule). No numbered rule was added or changed.

### Bugs fixed during the build

- `widgets/src/shared/types.ts`: a bad edit briefly dropped the
  `asNumber` function header (caught by reading the file back and
  restored in the same edit; the file now also gains
  `GetImportStatusResult` / `DraftOrderResult` types).
- TaskStatus used CSS classes (`widget-header`, `status`, `step`)
  that do not exist in `shared/styles.css`, so its header/status
  rendered unstyled. The step-19 Report library component uses only
  classes that exist; the refactor removes the dead classes.
- `SECURITY.md` (copied from step 18) still named the step-18 Neon
  branch's expiry as if it were this step's — reworded to the
  branch-generic rule, since the step-19 branch does not exist yet.
- Two more gate-found bugs are written up in full under
  Verification below: the 6-widget bundle breaking the isolated
  test runner (`isolate: false` fix), and the `.dev.vars`
  placeholder secret that a silent no-op replace left in place.

## Live (Dec 6, 2026 — staging verified, pushed; prod BLOCKED)

- Worker: **https://learn-mcp-step-19-staging.caruseibu.workers.dev**
  - staging version **8a665f6a-696e-4a6c-a0ea-90f1fe11b585** (deployed Dec 6 ~04:2x PKT).
  - prod: — BLOCKED (see below).
- Neon: branch `br-bold-dream-bdjcqent` created Dec 6 04:11 PKT **from step-11**
  (step-18 branch deleted first, delete-as-you-go; matches the steps 12–17
  pattern — migrations 000–009 inherited, 010–015 applied per step; step 19
  adds NO new migration). Branches 10/10. NEON_URL env var only, never in a
  file or git. (The build-time note above assumed a step-18 base; the live
  run followed the parent task's step-11 base.)
- Migrate: `npm run db:migrate` on step-19 — 000–009 skipped, 010–015 applied.
- Phase A (`operator/phase-a-step19.sh`): **202 passed / 13 skipped / 0 failed
  (215 tests, 16 files)** on real Neon (local build was 151/64/0 — the
  previously-skipped tests ran). Retrieval eval re-run with the real bge-m3
  embedder: **12/12** (10 answered, 2 correct abstentions, mean top-1 0.69,
  threshold 0.55). Typecheck exit 0; architecture check PASS (R1–R8, layout);
  evals part (a) **30/30 + 20/20 prompts valid**, (b)/(c) SKIP (no keys).
- D1 (10/10 → 8/10 → 10/10): exported + deleted `learn-mcp-step-10-auth`
  (backup `~/workspace/hackathon-mcp/d1-backups/learn-mcp-step-10-auth.sql`,
  25,983 bytes, 43 INSERTs) and `learn-mcp-step-11-auth` (59,135 bytes, 141
  INSERTs) — two slots were needed for the two step-19 DBs, mirroring step
  18's two-oldest pattern. Created `learn-mcp-step-19-auth-staging`
  (f7ffdf19-75ed-45a7-97be-53e6e2860a06) and `learn-mcp-step-19-auth`
  (7d7473b5-6067-402c-bcda-46596c3271c3). D1 auth migrations 0000 + 0001
  applied `--remote` on both. KV `learn-mcp-step-19-settings-staging`
  (2ee0ed3d…) + `learn-mcp-step-19-settings` (665ef4f7…); all 8 queues
  verified live. Fresh BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY per env
  via `wrangler secret put --env` (piped, never printed).
- Hyperdrive: `hyperdrive-step19.sh` first failed (account at the 10-config
  limit) — the script's delete still referenced the old step-17 config id
  (already deleted in step 18), so step-18-staging was never deleted. Fixed
  the delete id to f7d44fc1eb03436691c92a05928b8057 and re-ran: **step-19
  staging Hyperdrive 5e3c2e1a63944e68935e48cc40957ebf** created AFTER the
  final phase-a run, caching OFF, pointing at the step-19 branch. Staging
  Hyperdrive id filled into wrangler.jsonc; 1 TODO remains (prod Hyperdrive
  — no step-19-prod branch exists).
- Banner bug fixed before deploy (same as step 18): `src/index.ts:3323`
  still said "step 16 — security hardening"; fixed to step-19 wording.
- `/mcp` verify (throwaway script, deleted before commit; full log
  `~/workspace/hackathon-mcp/live-verify-step19-staging.log`):
  **70 passed / 0 failed**. GET / step-19 banner; unauth 401; discovery docs
  200; Alice + Bob OAuth tokens (EdDSA at+jwt, 837 chars); tools/list exactly
  29; resources/list 8 (6 widgets + 2 skills); widget URIs verified on the
  tool definitions (orders-table, sales-chart, kpi-card, draft-order,
  task-status); demo seed 27 orders; describe_schema; monthly_revenue;
  list_orders 27 (limit 50); get_sales_summary 949900; threshold 100,000 set
  → 1x Standing Desk (42,000) → threshold fires exactly once +
  order.created; report start → waiting_approval → wrong confirm word refused
  → sealed-token approve → published, totals 30 orders / 1,070,900 matching
  Neon (27 seeded + 1 created + 2 imported); Bob isolation (report not
  found, list_orders 0); drafts add/view/clear (tampered state refused);
  settings EUR read back; invite_member; audit_log 4 rows Alice / 0 Bob;
  subscribe + unsubscribe; list_recent_events shows threshold + order events.
- Script-side fixes during verify (not product bugs): `list_my_companies`
  returns `{companies: [{orgId, role}]}`; `get_report_status`'s workflow
  state is `state`, the DB row status is `currentStep`; `subscribe_to_events`
  takes `{name, webhookUrl}`; list_orders pages at 20 by default (use
  limit 50); `find_products` returns no matches for a fresh org — the seed
  copy does not copy `description_embedding`, so the desk id came from
  `list_catalog` instead (pre-existing seed limitation, same in step 18, not
  a step-19 bug); gated tools (update_company_settings, invite_member,
  unsubscribe_from_events) need the modern client; the write rate limit is
  20/min per user (script backs off and retries once); settings read-back
  needs a poll (KV eventual consistency, up to ~60s).
- Eval gate: `npm run evals` part (a) 30/30 + 20/20 valid; (b)/(c) SKIP.
  Retrieval eval 12/12 (above).
- Practice rollback on staging: DONE — bad version 3092f6e0 (broken
  list_orders description) deployed, `wrangler rollback --env staging`
  restored the good version 8a665f6a at 100% of traffic; GET / step-19 banner
  re-verified and the bad edit reverted in the tree before commit. Recorded
  in RELEASE.md.
- Commit / tag:
  - Commit: **ed0fb70** (137 files; direct child of step-18's 4c64eef)
  - Tag: `step-19-done` at ed0fb70 (pushed; first attempt hit a transient
    GitHub 422 on one tree upload, retry landed cleanly)
  - Fork main stays at `2201172` (verified live after push).

## PROD DEPLOY — BLOCKED (same three reasons as step 18; not faked)

1. No step-19-prod Neon branch exists (Neon 10/10; the only freed slot went
   to step-19 itself; no other deletable leaf — step-19 is the leaf). A prod
   Hyperdrive config has no branch to point at; prod must never share the
   step-19 branch.
2. No CI production gate: fork has 0 GitHub environments (no `production`,
   no required reviewers) and 0 Actions secrets (no CLOUDFLARE_API_TOKEN /
   CLOUDFLARE_ACCOUNT_ID).
3. No Carlo manual approval for prod.
The `step-19-done` tag therefore means staging verified + code pushed; prod
deploy is a separate, still-blocked step.

## Still open (human-only)

- Cross-client walk-through in claude.ai / ChatGPT (TEST-PLAN.md) + 20-prompt
  eval in both clients (results in `evals/results.json`, screenshots
  `claude.png` / `chatgpt.png` showing two different intents producing two
  different dashboard widgets in both clients).
- Custom-domain decision (workers.dev fallback stands — account owns 0 zones).
- Defence #5 is step 18's; step 19 has no separate defence item recorded.

## Decisions (open — parent/Carlo, do not guess)

- Q1–Q4: answered in `INTENTS.md` (see "Design decisions"). No
  open design question remains for the builder.
- Neon branch base: step-19 from **step-18**, following the
  established pattern (steps 12–17 used step-11 as base; step 18's
  NOTES record the same tension and follow step-11 — for step 19
  the parent's task names the base as "Neon branch step-19 from
  step-18", which is what this build assumes).
- Dev D1: local-only (see wrangler.jsonc), as in step 18.

## Blockers (parent — live work)

- **Step 18 is still uncommitted in parallel** (another agent is
  doing step-18 Cloudflare work). Do NOT start step-19 live work
  until step 18 is committed — and do not touch step-18 files,
  its wrangler.jsonc, or `.github/workflows/ci.yml` (none touched
  in this build).
- Neon branches `step-19` (from step-18) + `step-19-dev` for tests,
  via the Neon console (parent browser task). Before creating them,
  recount branches live and delete the just-completed step-18 leaf
  branch first if the 10-branch limit requires it (never main, dev,
  step-11, or the current/previous step). NEON_URLs as env vars
  only, never in a file or git.
- D1: export + delete `learn-mcp-step-10-auth` first (D1 is at
  10/10; step-19-auth is DB #17). Export first, SQL kept OUTSIDE
  the repo (holds users' emails), location recorded here when done.
  Only after step 10 is committed + tagged + screenshots in fork.
- Hyperdrive: delete the step-18 config first (free limit 10),
  create the step-19 staging + prod configs AFTER the final phase-a
  run (each phase-a run rotates the connector password and stales
  an earlier config — step-16/17 lesson). Caching OFF.
- Secrets per env via `wrangler secret put --env <name>` (fresh
  BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY per env, piped, never
  printed). D1 auth migrations applied `--remote` per env.
- 20-prompt eval in Claude + ChatGPT (human-only walk-through,
  parent browser tasks) — results in `evals/results.json`, plus
  screenshots `claude.png` / `chatgpt.png` showing two different
  intents producing two different dashboard widgets in both
  clients. No defence for step 19 (defences are steps 4, 8, 10, 15,
  18, 21).

## Pending Carlo (human-only)

- Manual eval pass in claude.ai / Claude Desktop / ChatGPT
  (20 dashboard prompts) + the Claude choice-only eval (needs an
  Anthropic API key, or it waits for the manual pass).
- Step 19 screenshots: `claude.png` / `chatgpt.png` in the step
  folder (parent browser tasks).

## Verification (builder's gate)

- Local gates, all green Dec 6 ~03:30 PKT (offline, no Neon):
  `npm run typecheck` exit 0; `npm test` (EMBEDDER=test) **151
  passed / 64 skipped / 0 failed (215 tests, 16 files)** — the
  real-DB blocks skip without NEON_TEST_URL, as in CI (step-18
  baseline was 149 passed / 64 skipped; step 19 adds the 2 new
  dashboard tests); `npm run evals` part (a) **30/30 prompts valid
  + 20/20 dashboard prompts valid**, parts (b)/(c) SKIP (no keys);
  architecture check PASS (R1–R8, layout); wrangler.jsonc parses,
  no step-18 IDs. `npm run eval:retrieval` exits 1 offline with
  "NEON_URL is not set" — expected, it needs the live branch.
- **Test-runner fix (real bug, found by the gate):** the default
  `npm test` (one workerd per file) does NOT pass with six widgets:
  `src/widgets.generated.ts` is 3.39 MB (each widget inlines the
  514 KB ext-apps runtime) and every per-file workerd startup dies
  with workerd's WebSocket 1009 "Message is too large" — files
  never run, totals vary run to run (33–56 of 215). Bisected Dec 6:
  step 18's 2.26 MB bundle passes 15/15 files (149/64, re-run
  here); a 5-widget 2.82 MB probe passes 15/16; the 6-widget
  3.39 MB bundle fails. Fix: `isolate: false` in
  `vitest.config.ts` (one shared workerd, bundle uploaded once;
  each file still gets its own isolated D1 + env — cross-tenant
  tests pass). `npm test` is green with it. Do not remove it
  unless a future step shrinks the bundle back under the limit.
  The deployed Worker has no such limit — this is a local test
  runner limit only.
- **`.dev.vars` secret fix (real bug, found by the gate):** the
  first `.dev.vars` kept the example placeholder
  `BETTER_AUTH_SECRET` (28 chars) — the replace script matched a
  redacted display string that was never in the file, so it
  silently did nothing (145 "secret too short" warnings in the
  test log). Fixed by replacing the line by prefix; both secrets
  are now fresh 64-hex, NEON_URL value line absent.
- Still to run live: `npm test` full suite with Neon — expect the
  step-18 baseline + new dashboard/widget tests, 0 failed, and
  watch for cross-file interference under `isolate: false` (the
  offline run shows none).
- `npm run db:migrate` on step-19 + step-19-prod; verify counts /
  RLS / policies / pgvector on both.
- Hyperdrive configs per env (caching OFF) + bindings in
  wrangler.jsonc; deploy to staging; live `/mcp` verification;
  deploy to prod ONLY after the eval gate + manual approval.
- 20-prompt eval run in Claude + ChatGPT (human-only) — results in
  `evals/`, two different intents producing two different widgets
  in both clients (screenshots).
- Tenant isolation: every dashboard intent and widget is scoped to
  the caller's company (cross-tenant suite green).
- Only then commit + tag `step-19-done` + push via `push_step.py`.
  NEVER commit/tag/push before the live verification. NEVER open a
  PR. NEVER submit the Google Form.

## Retrospective: where generative UI worked, and where a fixed UI would have been better

*(Drafted from the offline build; to be revised against the live
20-prompt eval results in Claude + ChatGPT — the eval, not this
draft, is the evidence.)*

**Where generative UI worked.**

- *The question is the navigation.* "How did we do last quarter?"
  needs no menu, no date picker, no chart-type picker: one sentence
  produces the monthly chart with the KPI totals in its caption.
  A fixed dashboard would need the user to find the right tab and
  the right period first — the exact friction Stockroom's managers
  complained about.
- *One tool, several screens.* `get_sales_summary` serves intents
  1, 7, 8 and 10 from the same three groupings; the model picks the
  grouping from the words ("top products" → product, "best
  customers" → customer). A fixed UI would need four separate pages
  for the same data.
- *Composition from small parts.* The five library components
  compose into six widgets without duplicating rendering code, and
  the two new widgets (KPI card, draft table) are each ~60 lines of
  mapping plus a host connection. The library, not the model,
  decides how a table or a chart looks — so the dashboard stays
  consistent however the question is phrased.
- *Live feeds, one screen each.* The draft (Durable Object), the
  import (queue) and the report (Workflow) are three different
  systems with three different shapes; as widgets they all look
  like the same dashboard, because each tool's result maps onto
  the same library.

**Where a fixed UI would have been better.**

- *No quarter picker.* There is no quarter argument on
  `get_sales_summary`, so "last quarter" is read off the monthly
  chart by the model instead of filtered by the server. A fixed
  dashboard with a quarter control would answer it exactly and
  cheaply; here the model must do the reading, and a wrong reading
  is a wrong answer with a confident chart attached.
- *One tool, one widget.* A real dashboard puts KPI cards above a
  chart on the same screen; MCP Apps gives one tool one widget, so
  intent 1's KPI numbers travel as caption text under the chart
  instead of as cards. The composition the user actually wants
  (cards + chart together) is not expressible without a dashboard
  tool or a host that composes widgets.
- *No widget is sometimes the right answer — and the model must
  know it.* Intent 9 (discount policy) is cited text; a widget
  would add chrome, not information. Generative UI's failure mode
  is over-generation: when every tool has a widget, the model is
  tempted to show one even when plain text is better. The eval's
  two no-widget prompts exist to catch exactly that.
- *Vague words stay vague.* "Which customers owe us the most?"
  sounds like a dashboard question, but the server has no
  receivables data — the honest answer is a different question
  ("best customers by total spent"). A fixed UI would never offer
  a button it cannot serve; generative UI will happily render a
  chart for a question it misunderstood. The guard is the tool
  description and the skill, not the widget.
- *Consistency costs a library.* The composable library is what
  keeps six widgets looking like one dashboard — but it is also
  real code to maintain: five components, shared styles, a build
  step that must stay in sync with the registry. A fixed dashboard
  pays that cost once; a generative one pays it every time a widget
  is added.

**What I learned:** how to make a model choose a screen — the
choice lives in tool and widget descriptions, not in widget code,
and a widget library keeps the screens consistent.

**What was hard and how I got past it:** one tool can point at
only one widget, so the "KPI cards above a chart" dashboard is not
expressible as-is — I recorded the limit in INTENTS.md and carried
the KPI numbers as caption text instead of faking a second widget.

**What I will learn next on my own:** how hosts compose multiple
widgets on one screen (and whether a dashboard tool is the right
next step), and how the choice-only eval scores change once the
20 prompts run live in Claude and ChatGPT.
