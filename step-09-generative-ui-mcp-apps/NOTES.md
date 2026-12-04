# Step 09 — Generative UI with MCP Apps

Live server: **https://learn-mcp-step-09.caruseibu.workers.dev/mcp**
(Worker `learn-mcp-step-09`, version b53d16e2-5394-4142-9d94-bf635e9ffc7d, deployed 2026-12-05.)

## Status

**DONE — committed, tagged `step-09-done`, pushed to fork `staging/main`
(Dec 5 ~03:20 PKT). 10th fully completed step (00–09).**

- Dev branch verified: migrations 000–008 all applied, RLS forced on
  10/10 tables, 10 tenant_isolation policies, pgvector present.
  Branch totals (cumulative from test runs, 66 tenants): flat 924,
  customers 171, categories 103, products 319, orders 931,
  order_items 931.
- Retrieval eval re-run vs the step-09 branch: **12/12** — answered
  10/10, abstained 2/2, mean top-1 similarity 0.69, threshold 0.55,
  real bge-m3 via Workers AI (`operator/eval-step.sh`, exit 0).
  Policy is now version 4 (re-embedded during the live run).
- Full suite Phase B (unified dev, `NEON_URL == NEON_TEST_URL == dev`,
  `operator/phase-b-step.sh`): **101 passed / 1 skipped / 0 failed
  (102 total), 7 files, vitest exit 0.** The 1 skip is the
  dedicated-tier test (no enterprise URL; no step-09 enterprise
  config — one config per DB, same as step 08).
- Hyperdrive config `a617fb50bd3c4b749ef1f021a753acb5`
  (learn-mcp-step-09, step-09 branch, caching OFF,
  stockroom_connector), block added to wrangler.jsonc. Redeployed
  version b53d16e2-5394-4142-9d94-bf635e9ffc7d. Bindings: SETTINGS KV,
  DB D1 `learn-mcp-step-09-auth`, HYPERDRIVE, AI, BETTER_AUTH_URL.
- Live /mcp verification **ALL PASS** (throwaway script, deleted
  after): full real OAuth (sign-up → PKCE authorize → consent →
  token; real EdDSA at+jwt, 802 chars; unauthenticated POST /mcp =
  401); tools/list = exactly **16 tools**; resources/list = exactly
  the 3 widget resources (ui://stockroom/orders-table, sales-chart,
  order-form); list_my_companies returns the personal company
  (admin, active); list_company_members (1 admin); demo seed into
  the test org 5/3/9/27/27; list_orders 20 on first page;
  get_sales_summary month 12 rows, total 949900.00; create_order
  2× Ergonomic Chair for Ali Raza → total 37000.00, completed,
  present in fresh list_orders; add_policy_document (live, real
  bge-m3 via AI binding) v1, 6 rules; search_sales_policy cites the
  10% rule (similarity 0.59) and abstains on an unrelated question;
  find_products returns Ergonomic Chair first (0.848);
  resources/read serves the orders-table HTML (MIME type
  `text/html;profile=mcp-app`).
- **Live quirks recorded:** (1) `tools/list` returns 16 tools —
  `list_catalog` IS listed, despite the code comment at
  src/index.ts:948 saying the model never sees it in tools/list
  (12 registerTool + 4 registerAppTool = 16 registrations, all
  visible). The comment is aspirational; the live behavior is the
  fact. (2) The seed copy does NOT copy `description_embedding`, so
  a fresh test org's products have NULL embeddings until
  `npm run embed` runs with that org in `EMBED_ORGS` (the script
  otherwise covers only the two demo orgs) — the live script now
  runs the embed right after the seed copy. (3) The seed copy also
  does NOT copy policy documents, so the test org has no passages
  until `add_policy_document` embeds them live — the live script
  adds the sales policy before the search checks. (4) The search
  cite similarity was 0.59 — just 0.04 above the 0.55 threshold
  (same tight-margin caveat as step 08's 0.05). (5)
  `list_my_companies` structuredContent uses `orgId` / `orgName`
  (not `organizationId` / `name`); `find_products` takes
  `{description, limit}` (not `{query}`) and returns
  `products[].product_id`; `create_order` returns
  `{orderId, total, ...}`; `list_orders` rowCount is the page size
  (20), not the total.
- Typecheck exit 0. Full suite no-Neon baseline (pre-sync):
  **72 passed, 30 skipped, 0 failed** (7 files). The 30 skipped
  are the real-DB blocks (gated on NEON_TEST_URL /
  NEON_ENTERPRISE_TEST_URL). The step-08 baseline was 67/27; the +5
  passing are the new widget tests.
- Cloudflare side DONE live: D1 `learn-mcp-step-09-auth`
  (304c739f-4cdb-40c2-854a-f6d5e91594fc, auth migrations applied
  --remote), KV `learn-mcp-step-09-settings`
  (3877cd816f244eb4a2c398e712ab1ce6), fresh production
  BETTER_AUTH_SECRET uploaded, Workers AI `AI` binding live. D1 usage
  now 8/10 (steps 06–13); steps 14–15 still need their D1s created.

## What was built

- Three React widgets in `widgets/src/` (Vite + vite-plugin-singlefile,
  one self-contained HTML file each; no external asset requests — the
  iframe CSP blocks them):
  - **OrdersTable** ← `list_orders`: paged table (next page via
    `callServerTool` with the same cursor), row click sends a message
    naming the selected order. There is no `get_order` tool, so the
    widget never promises a detail view.
  - **SalesChart** ← `get_sales_summary`: plain div bars (no chart
    library to bundle), label/value columns from the grouping
    (month → month + revenue; product → product + revenue; customer →
    customer + total spent), totals as a text caption too.
  - **OrderForm** → `create_order`: customer + product pick lists from
    the widget-only helper, submit via `callServerTool`; on a
    validation error the form keeps its state. Double-submit is
    disabled while a call is in flight — UI hygiene only, not
    idempotency (a retried submit still creates a second order; the
    step-06 known limit, fixed in step 12).
- Shared runtime (`widgets/src/shared/runtime.ts`): the `ontoolresult`
  params are the full `CallToolResult`, so widgets read
  `structuredContent` first and fall back to parsing the text content
  as JSON; `?payload=` dev preview (render a payload without a host);
  host theming via `getHostContext` / `onhostcontextchanged` (a
  `.dark` class on `<html>` + `color-scheme`; colours live in CSS
  custom properties with a `:root.dark` override; system font only).
- `scripts/build-widgets.mjs` + `npm run build:widgets` (also via
  `pretest` / `predeploy`): Vite build, then the ext-apps
  `app-with-deps` bundle (513,952 bytes) is inlined at the
  `/*__EXT_APPS_BUNDLE__*/` placeholder, rewritten from its
  `export{...}` ending to `globalThis.ExtApps = {...}` (the vendored
  skill's pattern), then `src/widgets.generated.ts` is emitted. The
  generated file is build output — gitignored (step-local
  `.gitignore`), never edited by hand. Bundle sizes: orders-table
  519,445 / sales-chart 518,869 / order-form 520,172 bytes; the build
  fails loudly over a 2 MB budget or a missing placeholder.
- Server wiring (`src/index.ts`): `list_orders`, `get_sales_summary`
  and `create_order` are registered with `registerAppTool` from
  `@modelcontextprotocol/ext-apps/server` (2.0.4, v2-native — its
  helpers take the SDK v2 `McpServer` directly; the skill's v1-style
  examples do not apply), each with `_meta.ui.resourceUri` pointing
  at its `ui://stockroom/...` resource, and their descriptions name
  the widget. The three resources are registered with
  `registerAppResource` and served with the MCP Apps MIME type. No
  CSP declarations (no external domains) and the host border stays on
  (default).
- `src/catalog.ts` + the `list_catalog` helper tool (16 tools total,
  11 read-only): the OrderForm's pick lists, capped at 100 customers
  / 100 products with a `truncated` flag. Registered with
  `_meta.ui.visibility: ["app"]` — hosts hide it from the model; the
  server still lists it in tools/list (visibility is a host-side hint,
  and the server cannot tell a widget call from a model call, so no
  server-side blocking is possible or wanted). Tenant-scoped exactly
  like the other tools (`forTenant`, RLS, no org id from input).
- Tests (`test/widgets.test.ts`): registration (`_meta.ui.resourceUri`
  on exactly the three widget tools, `visibility: ["app"]` on
  `list_catalog`, no UI meta elsewhere), resources/list (exactly the
  three resources, right MIME type), resources/read (exact generated
  bytes, runtime inlined, `#root` present, no external
  `src=`/`href=`/`@import url(`, under 2 MB, no seeded-company
  markers, no `postgresql://`, no `NEON_URL`), unknown-URI rejection,
  unauthenticated resources/list 401, and a real-DB block for
  `list_catalog` tenancy (caller's own 5 customers / 9 products; a
  second company sees 0/0 and none of the first company's names; a
  member, not admin, can use it for their own company). Two older
  tests were updated for the new resource surface
  (`test/sales.test.ts` "has no prompts", `test/tenancy/isolation.test.ts`
  case 2 — the resource surface is now only the three static widgets,
  no per-company resource exists); `test/auth.test.ts` and
  `test/sales.test.ts` tool lists updated to 16 tools / 11 read-only.

## Decisions (O1–O8 from the design prep)

- **O1** — `@modelcontextprotocol/ext-apps` 2.0.4 is v2-native:
  `registerAppTool(server: Pick<McpServer, "registerTool">, ...)` and
  `registerAppResource` compose directly with our SDK v2 `McpServer`.
  Where the vendored skill and the step disagree, the step wins.
- **O2 (resolved at build)** — `ontoolresult` params are the full
  `CallToolResult` (`McpUiToolResultNotification.params: CallToolResult`),
  so widgets read `structuredContent` with a text fallback. The same
  parsing applies to `callServerTool` results.
- **O3** — OrderForm pick lists come from the widget-only helper tool
  `list_catalog` (read-only, tenant-scoped, `_meta.ui.visibility:
  ["app"]`), per the design's explicit fallback.
- **O4** — Row click in OrdersTable sends a message via
  `app.sendMessage` naming the selected order (no `get_order` tool
  exists, no detail view promised).
- **O5** — OrderForm stays a widget (searchable pick lists +
  multi-field, not elicitation).
- **O6** — Host border left on (default), no CSP declarations (no
  external domains).
- **O7** — No widget-preview route in the Worker; widgets render from
  a `?payload=` query param when the built HTML is opened directly in
  a browser (dev preview; hosts render via resources/read, never with
  a query param).
- **O8** — `build:widgets` also inlines the ext-apps `app-with-deps`
  bundle at the `/*__EXT_APPS_BUNDLE__*/` placeholder, rewritten to
  `globalThis.ExtApps`, and generates `src/widgets.generated.ts` for
  the Worker to import — plus `pretest`/`predeploy` wiring and a
  `.gitignore` entry for the generated file.

## Reflection

- What I learned: the ext-apps 2.0.4 package is v2-native, so the
  vendored skill's v1-style imports do not apply — read the installed
  package's `.d.ts` files, not the skill's examples, when they
  disagree. And `ontoolresult` carries the whole `CallToolResult`,
  which makes the text fallback a one-line parse.
- What was hard: two script-side issues, neither a product bug. (1)
  Vite's default root made the widget outputs land in `dist/widgets/`
  instead of `widgets/dist/` — fixed by setting `root: "widgets"` in
  the Vite config. (2) The live OAuth check: the authorize response
  is `{"redirect":true,"url":"/consent?..."}` (the consent path is
  `/consent`, not `/oauth2/consent`), and the consent POST answers
  200 with a JSON redirect body carrying the code, not a Location
  header.
- What I will learn next: whether the widget rendering differs
  between Claude and ChatGPT (the per-client screenshots will show
  it), and whether the 514 KB ext-apps runtime per widget is worth
  sharing — for now each widget is self-contained, which is what the
  spec wants.

## Still open (needs the parent's live browser)

1. Claude + ChatGPT widget rendering test + `claude.png` /
   `chatgpt.png` in this folder (parent browser task) — screenshots
   must show a React widget rendering in both clients; note
   per-client rendering differences here. The curl live /mcp
   verification above proves the server end; the client test is the
   remaining proof that a real AI app can render the widgets.
   (Step 09 is not a milestone step, so no defence recording is due
   here.)

Everything else in the old Neon gate list is DONE: branch + migrate
(000–008, RLS 10/10), real embed + eval 12/12, full suite
101/1/102, Hyperdrive (caching OFF) + redeploy, live /mcp
verification, commit + tag `step-09-done` + push (this commit).

## Defence

Step 09 is not a milestone step, so no defence recording is due here.
Step 08's defence (≤5 min, Carlo's voice) is still open — see above.
