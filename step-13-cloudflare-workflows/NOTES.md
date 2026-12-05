# Step 13 — Cloudflare Workflows: NOTES

**Live server:** https://learn-mcp-step-13.caruseibu.workers.dev/mcp
**Deployed version:** 293e91b1-b63c-432a-b5ca-4ea92164ac29 (2026-12-05 ~12:20 PKT)
**Status:** DONE — Neon gate closed, Phase A green, Hyperdrive live, live /mcp verified 15/15. Commit + tag `step-13-done` pending.

## What this step adds

Durable sales reports via Cloudflare Workflows — one job with ordered,
retried steps and a status the model can check, instead of a single tool
call that times out or loses its place.

- **Workflow `generate_sales_report`** (`src/workflows.ts`, class
  `GenerateSalesReport`, bound in the same Worker — `wrangler.jsonc`
  `workflows`, exported from the entrypoint like the step-11 DO).
  Named steps, each retried 3 times (10s delay, exponential backoff):
  `record-run` → `read-orders` → `compute-totals` → `save-report` →
  `wait-approval` (`step.waitForEvent`, default 24h) → `publish`.
  While waiting the instance hibernates and uses no CPU.
- **Report logic** (`src/reports.ts`): `readYearOrders` (keyset
  pagination, 100 lines/page, RLS-scoped through the tenant router),
  `computeTotals` (pure — by month / product / customer + grand, a
  retry returns the same result), `recordRun` (INSERT … ON CONFLICT DO
  NOTHING), `saveTotals` (upsert on `run_id`), `readReport`,
  `markPublished` / `markRefused` / `markFailed`, `contextForRun`
  (membership re-read from D1 + tier re-resolved fresh — never the
  role captured when the run began), `approverIsAdmin` (role re-read
  right before publish).
- **A run ends REFUSED, not errored**, when the starter lost membership,
  the approver lost admin rights, or the approval timed out:
  `RunRefusedError` is caught in `run()`, the report row is marked
  refused with the reason, and the run returns normally. Any other
  error marks the report failed and lets the run error, so the failed
  step is retried per its config. `RunRefusedError` extends
  `NonRetryableError` from `cloudflare:workflows` — a refusal is final,
  not transient — and keeps the base class's `name`
  (`"NonRetryableError"`), because that is how the Workflow engine
  recognises a non-retryable step failure. Its message carries a
  `RunRefused: ` marker, and `run()` recognises refusals with
  `runRefusedReason()` (message marker, not `instanceof`): the engine
  rethrows a step's error as a new Error when it reaches `run()`, so
  `instanceof` does not survive the crossing. (Both halves of this
  were real bugs found in the finisher — see below.)
- **Migration 011** (`db/migrations/011_reports.sql`): `reports` table
  (id, org_id, user_id, run_id UNIQUE, year, name, status
  pending/computing/waiting_approval/published/refused/failed, totals
  JSONB, refused_reason, error, published_at) — RLS ENABLED + FORCED +
  `tenant_isolation`, connector grants SELECT/INSERT/UPDATE/DELETE,
  TRUNCATE revoked. RLS count 12 → 13.
- **Three tools (26 total, 14 read-only, 12 write):**
  `start_sales_report` (write + rate-limited — creates the reports row
  synchronously, status `'pending'`, BEFORE creating the instance, so
  the run is visible to its own company from the start and a missing
  row in `get_report_status` can only mean "not yours"; the instance's
  record-run step is INSERT … ON CONFLICT DO NOTHING and no-ops on the
  row made here), `get_report_status`
  (read-only — current step / error / totals when published; a foreign
  run reads as missing — the tool never consults the Workflow instance
  when the row is missing, because the instance's existence and state
  would leak another company's run), `approve_report` (write +
  rate-limited, admin only — sends the approval event; the publish
  step re-checks the approver is still admin AND the starter is still
  a member).
- **Free-plan note:** Workflows are included in Workers Free; a
  free-plan run keeps its state for 3 days — after that the instance
  is gone and `get_report_status` reports from the `reports` DB row
  alone (the tool handles a missing instance gracefully).

## Design questions — all settled during the build

- **Q1 — the vitest plugin DOES run Workflows locally.** `env.REPORT_WORKFLOW`
  is a real binding in the test worker; `introspectWorkflow` /
  `introspectWorkflowInstance` from `cloudflare:test` give `waitForStatus`,
  `waitForStepResult`, `getOutput` / `getError`. The real-DB tests drive
  the real Workflow class locally. No stubbing.
- **Q2 — a `step.waitForEvent` timeout DOES throw a catchable error inside
  `run()`.** Proven by the 2-second-timeout test: the run ends refused
  ("Approval timed out after 2 seconds"), the row is marked refused,
  the instance completes (not errored).
- **Q3 — `wrangler types` DOES generate the binding type:**
  `REPORT_WORKFLOW: Workflow<Parameters<GenerateSalesReport['run']>[0]['payload']>`.

## Cloudflare resources (live)

- D1 `learn-mcp-step-13-auth` (b41c1827-756c-4520-96e3-2e9da78d0c1f,
  ENAM; auth migrations 0000+0001 applied --remote) — **DB #10, the last
  one that fits the free limit. Step 14 needs the §2 deletion first**
  (delete the oldest step's D1/Neon branch only after its
  commit+tag+screenshots — never main, dev, current or previous).
- KV `learn-mcp-step-13-settings` (192751961b6a4827888846c3754b9289).
- Queues `learn-mcp-step-13-order-imports` (12307c1da2ac40998e0dea819458b56d)
  + `learn-mcp-step-13-order-imports-dlq` (81d673fab9d24b0d9f3c005d7f9d1ab4)
  — this step's own copies (each step owns its queues; step 12's Worker
  keeps consuming step-12's queues).
- Fresh production BETTER_AUTH_SECRET uploaded (generated in-process,
  piped, never printed; local .dev.vars has a different fresh secret).
- Worker `learn-mcp-step-13`, version 293e91b1-b63c-432a-b5ca-4ea92164ac29
  (Dec 5 redeploy with Neon + Hyperdrive).
- Hyperdrive `learn-mcp-step-13` (135b620ca9c44328bf92db7d6f28db9a,
  caching OFF) in front of the step-13 Neon branch.

## Verification

- `npm run typecheck` exit 0.
- Full suite, no-Neon baseline: **102 passed / 45 skipped / 0 failed**
  (11 files; step-12 baseline was 96/40 — +6 passing are the new
  report tests). The 45 skipped are the real-DB blocks.
- Live verification (throwaway script, deleted after) **19/19 PASSED** (Dec 4, no Neon yet):
  discovery live /mcp, unauthenticated 401, full real OAuth flow
  (sign-up, sign-in, PKCE authorize → consent → token, Bearer token),
  tools/list exactly 26 with the three report tools and annotations
  correct, resources/list exactly 5, skills/list = shared skill only,
  `start_sales_report` returns a runId, `get_report_status` /
  `approve_report` / `describe_schema` fail cleanly "Neon is not
  configured", `list_my_companies` returns the personal company
  (admin, active).
- **Dec 5, with Neon: full suite 140 passed / 7 skipped / 0 failed
  (147), retrieval eval 12/12, live /mcp verification 15/15 PASS**
  (report run bc2915d6… published, totals 27 orders / 949900 matching
  Neon exactly; tenant isolation for a second user) — full detail in
  "Neon-gate verification (Dec 5, finisher)" below.
- Live-check gotchas (script-side, not product bugs):
  - `wrangler d1 execute --file` failed first with `NOT NULL constraint
    failed: oauth_client.redirect_uris` — the earlier column list was
    truncated at 20 rows; the table has 36 columns. The test client
    needs `redirect_uris` set (JSON array, matching the authorize
    redirect_uri).
  - Token exchange 400 `invalid_client`: "client registered for
    client_secret_basic cannot use none" — a PKCE public client needs
    `token_endpoint_auth_method = 'none'` on the oauth_client row.
  - skills/list items carry the name in `frontmatter.name`, not a
    top-level `name` — the first script run asserted the wrong field.
  - The Cloudflare credential entry flakes occasionally (`api_key`
    fails, `access_token` fallback works) — the runner retried.

## Tests (`test/reports.test.ts`)

- Pure: `computeTotals` (by month/product/customer, distinct-order
  counts, sorted, rounded; purity; empty input totals zero).
- No-Neon: the three tools listed with the right annotations; year
  1999 rejected by the Zod schema before any Workflow starts;
  `get_report_status` / `approve_report` fail cleanly without Neon.
- Real-DB block (5 tests, skipped without NEON_TEST_URL): full
  start → wait → approve → publish end to end, totals checked
  against a direct Neon query (27 seeded orders); a member cannot
  approve (403-style, report stays waiting); starter removed mid-run
  → refused with "no longer a member" (Dave, a second admin,
  approves); approval timeout (2s, instance created directly via the
  binding) → refused with "timed out", instance completes; a second
  company cannot see or approve the first company's runs.

## Neon-gate verification (Dec 5, finisher)

- **Branch:** step-13 (br-odd-sun-bd3pz0hy, created from step-11 after
  step-12 was deleted — step-12's branch is gone, its live URL dark,
  accepted per delete-as-you-go). Migrate applied 010_imports +
  011_reports (000–009 already applied from step-11). Verified live:
  12 migrations (000–011), pgvector present, 13 tables RLS
  enabled+forced, 13 `tenant_isolation` policies.
- **Step-12 fixes synced in** (step 13 was built Dec 4 from step 12,
  before step 12's finisher fixes): the `customer_id`/`product_id`
  `SELECT id` bug in `src/imports.ts` (would have broken every import
  row), `readYearOrders` joins `c.id`/`p.id` → `c.customer_id`/
  `p.product_id`, `SELF.queue` → direct `worker.queue(batch, env)` in
  tests, `retryMessages` (not `retryBatch.retry`), premise tests
  `skipIf(hasRealDb)`, `readReport`/`markPublished`/`markRefused`/
  `markFailed` now filter `AND org_id = $2` (defence in depth — the
  test worker connects as the Neon owner, which bypasses RLS),
  `ensurePersonalOrganization` swallows "Organization already exists"
  (a removed user re-resolving hit an unhandled 500 via the
  deterministic personal-org slug), tests delete Carol/Dave's personal
  orgs before inserting them into Alice's, removal test restores Alice
  in `try/finally`, `waitForReportStatus` takes a `token` param.
- **Four bugs found by the finisher's test runs** (all fixed, all with
  root causes — see the test section):
  1. Connector-password failures (data-matrix + isolation case 4):
     `/tmp/set-conn-pass.mjs` had been wiped (VM replacement) and
     `phase-a-step13.sh` copied it from `/tmp`, so the connector
     password was never set. Fixed by copying from the durable
     `operator/set-conn-pass.mjs` (like `hyperdrive-step13.sh`
     already did).
  2. Cross-company leak in `get_report_status`: a missing row + an
     existing instance returned a success ("still starting"), leaking
     another company's run state. Fixed as above — row created
     synchronously by the tool, missing row → "not found", instance
     never consulted for a missing row.
  3. Refusals were retried: a `RunRefusedError` thrown inside
     `step.do` was retried 3 times over ~70s — and if the membership
     was restored in that window, the run published. Fixed by making
     it extend `NonRetryableError`.
  4. …but the first `NonRetryableError` fix still failed: the subclass
     renamed the error (`name = "RunRefusedError"`), and the engine
     recognises non-retryable failures by
     `error.name === "NonRetryableError"`. And once the name was kept,
     the run ended "failed" instead of "refused": the engine rethrows
     the step's error as a new Error, so `run()`'s `instanceof`
     check failed. Fixed by the `RunRefused: ` message marker +
     `runRefusedReason()`.
- **Phase A (Dec 5 ~12:16 PKT): retrieval eval 12/12** (answered 10/10,
  abstained 2/2, mean top-1 similarity 0.69, threshold 0.55, bge-m3
  via Workers AI); **full suite 140 passed / 7 skipped / 0 failed
  (147)** — the 7 skips are by design (5 premise tests + dedicated-tier
  test + one more premise test). Typecheck exit 0.
- **Phase B:** Hyperdrive config `learn-mcp-step-13`
  (135b620ca9c44328bf92db7d6f28db9a, caching OFF) in `wrangler.jsonc`;
  redeployed as version 293e91b1-b63c-432a-b5ca-4ea92164ac29 — deploy
  output shows `env.REPORT_WORKFLOW (GenerateSalesReport)` Workflow
  binding + both queue producer/consumer bindings.
- **Live /mcp verification 15/15 PASS** (throwaway script, deleted
  after): unauthenticated POST /mcp = 401; full real OAuth for two
  users (sign-up → pre-registered test-oauth-client, already in the
  step-13 D1 and linked to /mcp → PKCE authorize → consent → token;
  real EdDSA at+jwt, 802 chars; the consent page is JS-driven — POST
  JSON `{ accept, oauth_query }` to `/api/auth/oauth2/consent`);
  tools/list = exactly **26 tools** (incl. the 3 report tools);
  list_my_companies (personal company, admin); demo seed copied into
  A's org (5 customers / 9 products / 27 orders / 27 items / 28 flat —
  matches the demo company's counts exactly); list_orders 20 first
  page; **live report run bc2915d6-17bd-4fb2-9175-afd790cb1150:
  start → waiting_approval → approve → published, totals 27 orders /
  revenue 949900, matching a direct Neon query exactly**; tenant
  isolation: user B gets "Report run not found" for A's run and lists
  0 orders.
- **Live-verify script fixes (script-side, not product bugs):**
  Better Auth requires an `Origin` header on sign-up / authorize /
  consent / token (403 `MISSING_OR_NULL_ORIGIN` without it); the seed
  script has no psql here, so it ran through node `pg` with
  `:'my_org_id'` replaced by the quoted org id; tool calls go through
  method `tools/call` with `{ name, arguments }`, not the tool name as
  the method (returns -32601); `list_my_companies` returns
  `companies[0].orgId`, not `.id`.

## Open items

1. Live start → check until finished → approve in Claude and ChatGPT
   + `claude.png` / `chatgpt.png` in BOTH clients (parent browser
   task) — screenshots must show a report being started, checked until
   it finishes, and approved. (Same PNGs still owed for steps 08–11.)
2. A failed-step retry test via the dashboard (deferred — needs a
   poisoned run; the retry config is covered by the suite + the
   refusal tests).
3. Step 14 (Tasks) — the step-13 Workflow exposed as an MCP task, with
   the same approval gate. Step 14's finisher must sync the four
   finisher fixes above (they live in `src/reports.ts`,
   `src/workflows.ts`, `src/index.ts`, `test/reports.test.ts`,
   `operator/phase-a-step13.sh`) — step 14 was copied from step 13
   before they landed.

## Reflection

- What I learned: a refusal is not a failure — it is a final decision, and the Workflow runtime has to be told so in its own language (`NonRetryableError`, recognised by name), and the refusal has to survive the engine's error rethrow as a message marker, because `instanceof` does not cross that boundary.
- What was hard: the removal test failed four different ways in a row (connector password, cross-company leak, retried refusals, `instanceof` lost in the engine) — each one looked like the same test failing, but each had a different root cause, and only the live Neon rows (published vs refused vs failed) told them apart.
- What I will learn next on my own: Step 14 (Tasks) — the step-13 Workflow exposed as an MCP task, with the same approval gate.
