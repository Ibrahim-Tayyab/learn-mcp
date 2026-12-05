# Step 14 — Tasks (long-running work with Tasks, backed by the step 13 Workflow)

**STATUS: DONE — committed, tagged `step-14-done`, pushed to fork staging/main.**
**Live URL: https://learn-mcp-step-14.caruseibu.workers.dev** (version
feed3746-abe9-4434-a0a1-fed10e2c7482). Full suite **153 passed / 11 skipped /
0 failed** (164, 12 files), retrieval eval **12/12**, typecheck exit 0.
Live /mcp verification **33/33 checks PASS**.

**D1 resolution (the old block is MOOT):** `learn-mcp-step-14-auth` already
existed — created Dec 4, verified live via `wrangler d1 list` (D1 is 10/10,
step-06-auth through step-15-auth all exist; database_id
24bd8f27-221d-4799-aada-d742c9e37dd5, matches wrangler.jsonc — no
PENDING-D1-CREATION placeholder was present). The step-14-prep/BLOCKERS.md
export+delete plan for `learn-mcp-step-04-auth` is moot: step-04-auth was
never created. Auth migrations applied `--remote`, fresh production
`BETTER_AUTH_SECRET` uploaded via `wrangler secret put`.

**Neon:** step-14 branch br-noisy-rice-bdgq8pge, created from step-11 after
step-13 was deleted (delete-as-you-go; step-13's live URL is dark, accepted).
Migrate applied 010_imports + 011_reports + 012_report_confirmation
(000–009 inherited from step-11). Card tapped by Carlo while he watched.
NEON_URL == NEON_TEST_URL == step-14 (unified, no step-14-dev — Neon 10/10).

## What was built

- **Migration 012** (`db/migrations/012_report_confirmation.sql` + down):
  `reports` gains `order_count INT` and `requires_confirmation BOOLEAN NOT
  NULL DEFAULT false`; the status CHECK gains `'cancelled'`. RLS count stays 13.
- **Confirmation gate** (`src/reports.ts`): `REPORT_CONFIRM_THRESHOLD = 500`.
  `start_sales_report` first runs a cheap `COUNT(*)` of the year's orders
  (`countYearOrders`); over 500, the Workflow is created with
  `requiresConfirmation: true, orderCount: count` and the task starts
  `input_required`. Seeded data has 27 orders, so ordinary reports never trip
  it. The tool now also creates the reports row at start time (status
  `'pending'`, `createReportRow`) — in step 13 the row only appeared when the
  Workflow's record-run step ran, and a status check in between said "not
  found". `recordRun` is now an upsert marking `'computing'`. `markCancelled`
  moves a non-terminal row to `'cancelled'` (reason in `refused_reason`).
  `readReport` / `listReports` select `created_at`/`updated_at` (task
  timestamps) via one shared `parseReportRow` helper.
- **Workflow** (`src/workflows.ts`): a first step `wait-confirmation`
  (`step.waitForEvent`, type `"confirm"`, same 24h timeout) that runs ONLY
  when `requiresConfirmation` is true, BEFORE `record-run` — no orders are read
  before the user confirms. Decline (or timeout) → `RunRefusedError` → refused
  with a clear reason.
- **Tasks protocol** (`src/tasks.ts`): the SDK (2.4.0) has NO Tasks runtime —
  `tasks/get`, `tasks/list`, `tasks/cancel`, `tasks/update` are handled at the
  HTTP layer in the Worker's `fetch` handler, inside the `/mcp` branch after
  `requireMcpAuth` + `resolveTenant` (same auth, same tenant resolution as
  every MCP call). A task IS a Workflow run: **taskId = runId**. Source of
  truth is the `reports` row + the Workflow instance status — no new table.
  `tasks/get` returns the DetailedTask (`working` | `input_required` (+ the
  confirmation elicitation form) | `completed` (+ the CallToolResult the
  original call would have returned) | `failed` | `cancelled`); `ttlMs` = 3
  days (free-plan Workflow retention), `pollIntervalMs` = 2000. `tasks/list`
  maps rows only (no per-row instance lookups). `tasks/cancel` terminates the
  instance + marks the row cancelled. `tasks/update` checks, in order:
  ownership → actually waiting (row + instance `waiting`) → starter still a
  member (else cancel + -32602 "no longer a member") → answerer IS the starter
  (else -32602 "Only the user who started this task can answer") → the
  elicitation answer (`accept` + `content.confirm === true` confirms;
  `decline`/`cancel`/false refuses). Unknown/foreign task → -32602 "Task not
  found", same message either way. **Check order note:** the member check
  comes BEFORE the same-user check deliberately — a removed starter cannot
  reach the handler at all (tenant resolution 401s them first), so it is
  another member of the company who triggers the cancellation.
- **Capability + declaration** (`src/index.ts`): `server.server.registerCapabilities({
  extensions: { "io.modelcontextprotocol/tasks": {} } })` in `createServer`
  (must run before connecting). `start_sales_report` declares
  `execution: { taskSupport: "optional" }` — **not in the `registerTool`
  config**: SDK 2.4.0's `registerTool` destructures the config and passes
  `void 0` as the execution (verified in the installed
  `node_modules/@modelcontextprotocol/server/dist/mcp-*.mjs`), so the flag is
  set on the returned `RegisteredTool` (`tool.execution = ...`), which is what
  `tools/list` serializes. "optional", not "required": fallback clients keep
  working. A tool handler CANNOT return a `CreateTaskResult` in this SDK
  (the codec's decode kinds are `complete | input_required | invalid`), so
  the handler still returns the plain result and the runId IS the task handle.
- **TaskStatus widget** (`widgets/src/task-status/`, `ui://stockroom/task-status`):
  status + current step, Refresh button re-calling `get_report_status` via
  `app.callServerTool`, totals when published (grand + top 6 by month/product/
  customer), reason shown for refused/cancelled. `get_report_status` is now a
  `registerAppTool` with `_meta.ui.resourceUri`. Resources/list is now 6
  (4 widgets + 2 skills). Widget bundle 519,889 bytes (under the 2 MB budget).
- **Tests** (`test/tasks.test.ts` + updates in `test/widgets.test.ts`,
  `test/tenancy/isolation.test.ts`, `test/reports.test.ts`): no-Neon — initialize
  advertises the extension, tools/list shows `taskSupport: "optional"` +
  the TaskStatus `_meta`, resources/list = 6, tasks/* fail cleanly with
  "Neon is not configured", unknown tasks/* method → -32601, non-tasks methods
  still reach the MCP handler. Real-DB block (9 tests, skipped without
  NEON_TEST_URL): unknown taskId → -32602 on every method; happy path
  (tasks/get working → approve → completed with totals matching Neon);
  cancel → cancelled (task + report row agree); cross-company
  (get/cancel → -32602, list never shows the foreign run); confirmation —
  600 bulk orders seeded into Bob's throwaway org → `input_required` with
  the form stating "600 orders" → a different user cannot answer →
  decline refuses →
  confirm runs to published with the seeded totals (the bulk orders have no
  lines, so the totals are still the 27 seeded orders) → removal of the
  starter mid-wait cancels the task. The step-13 timeout test's `ReportParams`
  literal gained the two new fields.

## Client support (re-checked 2026-12-05 — official extension client matrix crawled live, 12:37 UTC)

**Correction to the 2026-12-04 table above:** the live client matrix shows
the Tasks column **BLANK for every client — Claude (web/Desktop/Code) and
ChatGPT alike**. No client lists Tasks support yet, despite the README's
"GA in Claude 24 Nov 2026" note and the earlier yage.ai summary. The live
client test (parent browser work) is the only thing that proves what Claude
actually does with a task — record it honestly, and do not claim "Full"
support for any client until a client demonstrates it.

| Client | Tasks |
| --- | --- |
| Claude (web) | **Full** |
| Claude Code | Full |
| Glean, MCPJam | Full |
| ChatGPT | **Unsupported** |
| VS Code Copilot, Cursor, Claude Desktop | Unsupported |

ChatGPT does not declare the Tasks extension, so in ChatGPT the fallback is
what runs: `start_sales_report` + `get_report_status` + the TaskStatus widget.
That fallback works in every client, with or without Tasks support. The live
client test must show the task flow in Claude and the fallback flow in ChatGPT,
and record the difference honestly.

## Cloudflare resources created live (all verified 2026-12-05)

- KV `learn-mcp-step-14-settings` (**643a4028a4fb4d949a7e88a86e04c44c**)
- Queues `learn-mcp-step-14-order-imports` (5986ce9964eb4a5383558ca832a3bec0) +
  `learn-mcp-step-14-order-imports-dlq` (fc4861165618413ba118174bdbbd2369)
- D1 `learn-mcp-step-14-auth` (**24bd8f27-221d-4799-aada-d742c9e37dd5**) —
  already existed (created Dec 4); auth tables present, incl.
  user/session/member/organization/oauth_client. Auth migrations applied
  `--remote`.
- Hyperdrive config **7f57b33d3744450aa3ff59ecf7b1723d**
  (learn-mcp-step-14, step-14 branch, caching OFF, stockroom_connector),
  block in wrangler.jsonc.
- Worker **learn-mcp-step-14** deployed, version
  **feed3746-abe9-4434-a0a1-fed10e2c7482** —
  https://learn-mcp-step-14.caruseibu.workers.dev (Workflow
  generate-sales-report, queues, Hyperdrive, D1, KV all bound).
- Fresh production BETTER_AUTH_SECRET uploaded via `wrangler secret put`
  (piped, never printed). Local `.dev.vars` has a different fresh secret,
  as always.

## Verification (Phase A + live, 2026-12-05)

- `npm run typecheck` exit 0. Gotchas fixed en route: (1) `registerTool`
  config has no `execution` — set it on the returned RegisteredTool (see
  above); (2) the requireMcpAuth callback must return `Response`, not
  `Response | null` — the tasks call site now checks the null and falls
  through to the MCP handler; (3) `src/widgets.generated.ts` /
  `src/skills.generated.ts` did not exist after the copy — run
  `npm run build:widgets && npm run build:skills` (or `npm test`, whose
  `pretest` does it) before typecheck.
- Retrieval eval **12/12** (10/10 answered, 2/2 abstained, mean top-1 0.69,
  threshold 0.55, real bge-m3 via Workers AI).
- Full suite **153 passed / 11 skipped / 0 failed** (164, 12 files),
  4th Phase A run. The 11 skips are by design (premise tests +
  dedicated-tier test).
- **Live /mcp verification 33/33 checks PASS** (throwaway script, deleted
  after): GET / = step-14 server; unauth POST /mcp = 401; protected-resource
  + authorization-server discovery 200; full real OAuth for two users
  (sign-up → PKCE authorize → token; real EdDSA at+jwt, 805 chars);
  list_my_companies (personal company, admin); demo seed 27 orders /
  revenue 949900; initialize advertises `io.modelcontextprotocol/tasks`;
  tools/list = **26 tools**, `start_sales_report` declares
  `taskSupport: "optional"`, `get_report_status` has the TaskStatus widget;
  resources/list = **6** (4 widgets + 2 skills); happy path start →
  tasks/get `working` → `waiting_approval` → approve → tasks/get
  `completed` with totals 27 / 949900 matching Neon; Bob's tasks/get on
  Alice's run → -32602, tasks/list never shows it; cancel flow → tasks/get
  `cancelled`, `get_report_status` agrees; confirmation gate in Bob's
  throwaway org (1 customer + 600 orders) → `input_required` with the form
  stating "600 orders" → decline → `failed` with the refusal reason →
  fresh run accept → `waiting_approval` → approve → `completed` → bulk
  data deleted, 0 orders left.

## Step 14 Neon gate — DONE (2026-12-05)

1. ~~Neon branch step-14 from step-13 (+ step-14-dev)~~ — branch step-14
   (br-noisy-rice-bdgq8pge) created from step-11 after step-13 was deleted
   (delete-as-you-go; step-13's live URL dark, accepted). No step-14-dev —
   Neon 10/10. NEON_URLs as env vars only. ✓
2. Migrate 000–012 ✓ (010 + 011 + 012 applied; 000–009 inherited from
   step-11), RLS 13 tables/policies, pgvector, migration 012 columns. ✓
3. Full `npm test` with NEON_URL == NEON_TEST_URL — **153/11/0**. ✓
4. D1 already existed (see top) → Hyperdrive config (caching OFF),
   block into wrangler.jsonc, redeploy. ✓
5. Live /mcp verification 33/33 ✓ (see Verification). Claude/ChatGPT
   task test + `claude.png` / `chatgpt.png` still open — parent browser
   task.
6. Commit + tag `step-14-done` + push via push_step.py. ✓

## Finisher findings (2026-12-05)

- **Port, not stale copy:** step-14-tasks was copied from step-13 BEFORE
  the four step-13 finisher fixes landed. The port onto a fresh copy of
  committed step-13 kept the real step-14 work (migration 012,
  src/tasks.ts, test/tasks.test.ts, TaskStatus widget) and restored all
  four fixes: (1) `RunRefusedError extends NonRetryableError` + the
  `RunRefused: ` message marker + `runRefusedReason()` (the engine
  rethrows step errors, instanceof doesn't survive); (2) JOINs
  `c.customer_id = o.customer_id` / `p.product_id = oi.product_id`;
  (3) explicit org filters in readReport/listReports/markPublished/
  markRefused/markFailed/markCancelled (test worker connects as Neon
  owner, bypasses RLS); (4) `get_report_status` never consults the
  Workflow instance when the row is missing (cross-company leak); plus
  the step-12 fixes (imports.ts `SELECT customer_id AS id` /
  `product_id AS id`; auth.ts `ensurePersonalOrganization` slug-collision
  try/catch). Kept step-13's src/auth.ts, src/tenant.ts, src/skills.ts.
  The stale copy was preserved at `.step14-old-port/` during the port
  and deleted after commit.
- **Real product bug found by probe:** a Workflow waiting on
  `step.waitForEvent` reports instance status **"running"**, not
  "waiting", in the vitest plugin (probed with a throwaway test, deleted
  after) — src/tasks.ts now accepts both "waiting" and "running" as
  alive-and-waiting in `getTaskState` and `handleUpdate`. The live
  verify confirmed the real runtime behaves the same way (the
  confirmation gate showed `input_required` correctly).
- **Test-file fixes (script-side, not product bugs):** test/imports.test.ts
  used SELF.queue (DataCloneError, LoopbackServiceStub) — replaced with
  step-13's direct `worker.queue(batch, env)` version + `retryMessages`
  handling; premise tests ("fails cleanly when Neon is not configured")
  restored to `it.skipIf(hasRealDb)` in reports/tasks/durable-objects/
  skills tests; `toBe(false)` on tools/call isError restored to
  `toBeUndefined()` (successful calls omit isError) in reports.test.ts +
  tasks.test.ts helpers; production.test.ts RLS policy count 12 → 13;
  reports.test.ts/durable-objects.test.ts/skills.test.ts/production.test.ts
  restored from step-13 with only step-14 deltas (timeout-test params
  `requiresConfirmation: false, orderCount: 27`; Carol/Dave personal-company
  drop before adding them as members — otherwise their tokens resolve to
  their personal orgs).
- **Operator-script fix:** `dynamic_credentials.py` has NO `__main__` —
  running it as a script returns empty; the token surrogate must be
  fetched via the library call
  `dynamic_credential_entry('custom.cloudflare')['surrogate']` (38 chars,
  `hsurr:` prefix) — fixed in operator/phase-a-step14.sh (new file) and
  operator/hyperdrive-step14.sh line 10; cf-wrangler.sh's empty token was
  masked because wrangler falls back to a stored OAuth login in
  ~/.config/.wrangler.
- **Live-verify script fixes (script-side, not product bugs):** Better Auth
  requires an `Origin` header on sign-up / authorize / token (403
  `MISSING_OR_NULL_ORIGIN` without it); authorize returns 200 JSON
  `{"redirect": true, "url": ...}`, not a 302 + Location — accept either;
  `list_my_companies` returns `companies[0].orgId`, not `.id`; the
  streamable-HTTP transport answers single-shot requests (like tasks/get)
  with a plain JSON body, not SSE — the script parses both. **OAuth
  resource indicator (the big one):** without the RFC 8707 `resource`
  parameter the token endpoint issues a 32-char OPAQUE access token, which
  the server's requireMcpAuth cannot verify ("no token payload", HTTP 401
  on /mcp) — verifyAccessTokenRequest only verifies JWS tokens locally.
  With `resource=<mcp URL>` in BOTH the authorize request and the token
  exchange, it issues a real EdDSA at+jwt (805 chars, aud = the /mcp
  resource, azp = client, sid present). The client must also be LINKED to
  the resource: the pre-inserted `live-verify-step14` oauth_client row had
  no link, so authorize first failed with `invalid_target` ("client is
  not linked to resource(s)"); fixed by inserting the link row into
  `oauth_client_resource` (the `oauth_resource` row for the /mcp URL
  already existed). Real clients (Claude/ChatGPT) send the resource
  indicator and register via DCR, which creates the link automatically —
  this only bites hand-rolled scripts.

## Reflection

- What I learned: the Tasks extension is mostly wire vocabulary in the
  TypeScript SDK — the server has to own the protocol at the HTTP layer, and
  the one place the SDK *does* speak Tasks (`execution.taskSupport`) is not
  reachable through the public `registerTool` config, only through the
  returned object. Reading the installed runtime (not the .d.ts summary) is
  what settled both facts.
- What was hard: the confirmation check order. The natural order (same-user,
  then member) makes the member check unreachable, because a removed user
  never gets past tenant resolution. The fix — member first, same-user
  second — only became clear by tracing who can actually call the handler.
- What I will learn next on my own: how Claude web actually renders an
  `input_required` task (elicitation form in-chat vs a task panel), from the
  live client test — that decides whether the form wording needs tuning.

## Open items

- [x] D1 (already existed — see top) → deploy → live verification 33/33 → commit/tag/push.
- [x] Step 14 Neon gate (above).
- [ ] Live client test: task flow in Claude, fallback flow in ChatGPT — plus `claude.png` / `chatgpt.png` (parent browser work). Note the Dec 5 client-matrix finding: no client lists Tasks support yet, so the test must record what Claude actually does, not what the README claims.
- [ ] No defence for step 14 (not a milestone step).
