# Step 17: Testing and Observability — NOTES

> Stockroom's ask: prove the server works before a customer depends on
> it — tests in the Workers runtime, an eval set the model can be graded
> against, and logs that say what happened without leaking what was in
> the data.

## What was built

| Piece | File | What it does |
| --- | --- | --- |
| Structured JSON logging + custom spans | `src/logging.ts` | `logEvent` (one JSON object per line), `withToolLogging` (start + completion line per tool call, result ok/error/refused), `withSpan` (one completion line per span: `db.query`, `events.publish`, `imports.enqueue`, `report.create`). Never logs args, row contents, personal data, secrets, SQL text or queue bodies. |
| Logging wired in | `src/index.ts` (one place) | The `server.registerTool` wrapper, right after `new McpServer(...)`. Covers all 29 tools by construction — including the 5 widget tools, whose `registerAppTool` delegates to `registerTool` internally. Spans around the 2 `EVENT_QUEUE.send` calls, `ORDER_IMPORTS.sendBatch`, `REPORT_WORKFLOW.create`, and inside `queryClient` (`src/neon.ts`, the choke point every query passes through once). |
| Eval prompts | `evals/prompts.json` | 30 prompts: one per tool for the 28 tools the model can call (`list_catalog` is widget-only — the model never calls it, so it has no prompt) plus a second variant each for `answer_business_question` and `get_sales_summary`. Each prompt names the expected tool, the arguments, and the widget (or null). ID values are shape-only placeholders in valid UUID format, not real rows. Destructive tools are prompted as first calls, so their arguments carry no confirmationToken. |
| Eval runner | `scripts/eval-prompts.mjs`, `npm run evals` | Part (a) validation — always runs, no keys, CI-safe: parses the tool catalogue out of `src/index.ts` (tool name, input keys, readOnlyHint, widget URI) and checks every prompt against it. Part (b) choice-only — needs `ANTHROPIC_API_KEY` + `STAGING_URL` + `MCP_ACCESS_TOKEN`: fetches tools/list from staging, sends each prompt to the Claude API, checks the model chose the expected tool with the expected arguments; writes `evals/results.json`. Part (c) live read-only run — needs `STAGING_URL` + `MCP_ACCESS_TOKEN`: calls the `readOnly` prompts against staging with tools/call. Skipped parts print SKIP and do not fail the run. |
| Architecture | `ARCHITECTURE.md` | The server's boundaries R1–R10 (driver in 2 files, connections in 2 places, tenant/transactions in the tenant module, `queryClient` choke point, logging through `src/logging.ts` only, `any` only with a comment in 2 files, self-contained steps, tools registered in one place, secrets never in code, RLS + re-checks for new work). |
| Architecture check | `scripts/check-architecture.sh` | Enforces R1–R8 + layout. Prints one line per failure — rule, file, line — exits non-zero on any failure. Fails when a required folder/file is missing and when a search that must find something finds nothing. Its top comment states what it cannot catch. |
| Observability | `OBSERVABILITY.md` | What is logged, what is never logged, how to read the logs, what this step does not do (no log shipping, no OpenTelemetry exporter, no per-company log separation). |
| CI | `.github/workflows/ci.yml` (repo root) | On every push to `main` / `staging/main`: `npm ci`, typecheck, tests (offline — real-DB blocks skip without `NEON_TEST_URL`), `npm run evals` (keyless part), architecture check. $0, secret-free. |
| Logging test | `test/logging.test.ts` | 10 tests: `logEvent` shape + never-throws, `withToolLogging` start/ok lines, args never logged, `isError` → error, thrown error → error + re-throw, `RunRefused: ` → refused, `withSpan` ok/error lines, and a real tool call through the live worker proving the wrapper passes results through unchanged. |

## Results so far

- `npm run evals` (part a): **30/30 prompts valid**. Parts (b) and (c) SKIP without keys — see "$0 route" below.
- `npm run typecheck`: clean.
- `test/logging.test.ts`: **10/10 pass** (offline, no `NEON_URL` — the integration test asserts the clean "Neon is not configured" failure in that mode).
- `bash scripts/check-architecture.sh`: **PASS** on the clean tree.
- Deliberate-violation test (run Dec 6 ~01:40 PKT, temp copy under `/tmp/step17-arch-test`, deleted after): clean copy PASS (exit 0); after adding `import { Pool } from "pg";` to line 1 of `src/search.ts`, the check failed exactly as designed — `FAIL [R1] src/search.ts:1: appears outside src/neon.ts src/tenant-router.ts`, exit 1.
- Full suite + retrieval eval: phase-a run 1 (Dec 6 ~01:42 PKT, log
  `~/workspace/hackathon-mcp/phase-a-step17-run1.log`) — **green on the
  first run: retrieval eval 12/12** (answered 10/10, abstained 2/2,
  mean top-1 0.69, threshold 0.55, real bge-m3), **full suite 200
  passed / 13 skipped / 0 failed (213, 15 files)**. The 13 skips are
  by design (premise tests + dedicated-tier test). No phase-a rerun
  was needed, so the Hyperdrive config created after it holds the
  current connector password.
- Live /mcp verify: **51/51 checks PASS** (throwaway script, deleted
  after; run log `~/workspace/hackathon-mcp/live-verify-step17-run5.log`).
  GET / = step-17 server; unauth POST /mcp = 401; discovery 200;
  full real OAuth for two users (sign-up → PKCE authorize → consent →
  token; real EdDSA at+jwt, 805 chars); tools/list = **29 tools**;
  resources/list = **6** (4 widgets + 2 skills); demo seed 27 orders
  into Alice's org; threshold fires exactly once on a large order
  (December total 79,500 seeded, threshold set to 100,000, one Standing
  Desk at 42,000 crosses it); report start → waiting_approval →
  approve first call `input_required` (form names the run) → wrong word
  refused, still waiting → sealed-token approve → published, totals
  grand 28 orders / 991900 matching Neon (949900 seeded + 42000);
  Bob's get_report_status on Alice's run → not found, Bob list_orders 0;
  clear_draft first call `input_required` (asks CLEAR) → tampered
  state → -32602 → two-call confirm clears, draft empty;
  update_company_settings confirmed → EUR read back; invite_member
  confirmed → audit_log row (ok, detail = invitation id) for Alice's
  org, 0 rows for Bob's org; subscribe → confirmed unsubscribe;
  list_recent_events ok. Live-verify OAuth client
  `live-verify-step17` pre-inserted in the step-17 D1 + linked to the
  /mcp resource (oauth_client_resource); the oauth_resource row is
  created by the first discovery hit. Script-side fixes (not product
  bugs): sign-up needs an `Origin` header; consent is answered with
  the signed query from the consent page's own URL; `get_report_status`
  reports its status in `currentStep` with a `published` boolean;
  `list_orders` paginates (default 20); a tampered seal must be sent
  as top-level `requestState`, not as `confirmationToken` in arguments.
- **Live log-line check (tail) — NOT done: it needs Carlo's approval.**
  An attempt to run `wrangler tail` while making a live tool call was
  not approved in time, so it was not performed and was not retried.
  The logging is proven by `test/logging.test.ts` (shape) and the live
  verify (the wrapper is transparent on the deployed worker), but no
  one has yet watched a real JSON log line arrive in Workers Logs from
  the deployed worker. Re-run when Carlo approves: start
  `wrangler tail --format json`, make one authenticated tools/call,
  look for the `tool_call` line.

## $0 route — what needs a key or a human

No Anthropic API key exists, so the evals run the $0 route: part (a)
validation runs now and in CI; parts (b) and (c) are written and wait.

- **Part (b) choice-only eval** needs `ANTHROPIC_API_KEY` (Claude API),
  `STAGING_URL` (default `https://learn-mcp-step-17.caruseibu.workers.dev`)
  and `MCP_ACCESS_TOKEN`. Getting the token: run the same OAuth
  sign-up → authorize → consent → token flow the step-16 live verify
  used, against the staging server. The token is passed in the
  environment and never written to a file. Command:
  `ANTHROPIC_API_KEY=... MCP_ACCESS_TOKEN=... npm run evals -- --claude`
- **Part (c) live read-only run** needs `STAGING_URL` + `MCP_ACCESS_TOKEN`:
  `MCP_ACCESS_TOKEN=... npm run evals -- --live`
- **Manual eval pass (human-only, Carlo):** the step spec also wants a
  manual pass in each client — claude.ai, Claude Desktop, ChatGPT —
  running the prompts and checking the tools, widgets and answers by
  hand. Not attempted here; do it after the deploy and record the
  result here.
- **Retrieval eval** (`npm run eval:retrieval`, 12 questions) needs the
  phase-a embed run first; it runs against the step-17 Neon branch.

## Tool-overlap review — PROPOSALS ONLY, Carlo decides

Read the whole 29-tool surface and looked for tools that do the same
job. Nothing was renamed, merged or deleted — every proposal below
needs Carlo's decision, and the default is to keep the tool as it is.

1. **`get_sales_summary` (widget) vs `answer_business_question`.**
   The same aggregations (by month, product, customer) exist in both.
   Difference: `get_sales_summary` is a widget-only tool — the model
   never calls it directly, it surfaces the widget — while
   `answer_business_question` is the text answer the model calls.
   PROPOSAL: keep both and document the split (widget display vs text
   answer). Alternative: fold the `groupBy` variants into
   `answer_business_question`'s question enum and keep the widget as a
   display-only surface. — **Decision: pending Carlo.**
2. **`compare_designs` vs `answer_business_question`.** Both take the
   same `BusinessQuestionInput`; `compare_designs` runs the question
   twice (flat staging table + normalized tables) and compares.
   PROPOSAL: keep — `compare_designs` is the step-5 design-comparison
   teaching tool, not a duplicate answerer. — **Decision: pending Carlo.**
3. **`create_order` (widget) vs the draft flow (`add_to_draft` /
   `view_draft` / `clear_draft` / `submit_draft`).** Two ways to create
   an order. PROPOSAL: keep — different teaching goals (step-9 widget
   vs step-11 Durable Objects draft). — **Decision: pending Carlo.**
4. **`get_import_status` / `get_report_status` / `list_recent_events`.**
   Three status tools with the same shape (an id in, a status out).
   PROPOSAL: keep — they serve three different async systems (imports
   queue, report Workflow, events). The consistent shape is good
   design, not duplication. — **Decision: pending Carlo.**
5. **`search_sales_policy` vs `find_products`.** Both are semantic
   search, but over different corpora (policy passages vs products).
   PROPOSAL: keep. — **Decision: pending Carlo.**
6. **`list_orders` (widget) vs `answer_business_question`
   `orders_by_month`.** Rows vs aggregates. PROPOSAL: keep. —
   **Decision: pending Carlo.**

Overall: 29 tools across 8 systems (schema/questions, orders/drafts,
imports, reports, events, members/settings, policy/products, widgets).
The surface is intentionally broad — each step added its own tools —
and no overlap found justifies a merge on its own. If Carlo picks any
proposal above, apply it as its own change (never with a rule change).

## Bugs found and fixed in this step

1. **`.dev.vars` held the example placeholder as `NEON_URL`.**
   The step-17 `.dev.vars` (copied from `.dev.vars.example`) still had
   `NEON_URL=postgresql://<user>:<password>@<host>/<database>?sslmode=require`
   — the placeholder, 64 characters. With no shell `NEON_URL` set, the
   test worker loaded it, `resolveConnectionString` returned it (it is
   non-empty), and the tier lookup tried to open a Pool with it:
   `pg-connection-string` threw `TypeError: Invalid URL string` as an
   uncaught exception (see bug 2). Fix: deleted the `NEON_URL` line from
   `.dev.vars`. The real URL is passed as a shell env var for tests and
   phase-a and is never written to a file. An absent `NEON_URL` now
   fails cleanly ("Neon is not configured") instead of crashing.
   Lesson: a placeholder connection string is worse than no connection
   string — absent fails cleanly, present-but-invalid crashes.
2. **Tenant resolution could escape as an uncaught exception.**
   `resolveTier` re-throws any tier-lookup error that is not "does not
   exist", and the `protectedHandler` in `src/index.ts` called
   `resolveTenant` with no try/catch — so a bad connection string (bug
   1), a dead/suspended Neon branch, or a transient network error
   during tier resolution killed the whole MCP request with an
   uncaught exception instead of a clean error. Fix: wrapped the
   `resolveTenant` call in try/catch; on error it logs the message with
   `console.error` and returns a JSON-RPC `-32603` error whose message
   goes through `safeErrorMessage` (any `postgresql://…` URL is
   redacted). The tenancy rule is unchanged: an unknown tier error is
   never silently treated as "shared" — the request fails cleanly
   instead. Found by the new `test/logging.test.ts` integration test
   (it called `describe_schema` offline and the worker crashed instead
   of failing cleanly). The fix is in `src/index.ts` around the
   `protectedHandler`; no rule in `ARCHITECTURE.md` changed.
3. **Stale span names in a comment.** `src/logging.ts`'s header listed
   span names `queue.send` / `workflow.create`; the real spans are
   `events.publish` / `imports.enqueue` / `report.create`. Fixed the
   comment to match the code.

## Phase-a (done)

`operator/phase-a-step17.sh` (copy of step-16's, including the
Hyperdrive local connection-string line): embed → retrieval eval 12/12
→ full tests with `NEON_URL == NEON_TEST_URL` (the step-17 branch).
Run 1, Dec 6 ~01:42 PKT, green first try (see "Results so far").
Then the step-17 Hyperdrive config was created AFTER the final phase-a
run — config `2b8fd8a31d66488f8c2c2fbbdc6375bb` (learn-mcp-step-17,
caching OFF, stockroom_connector), bound in `wrangler.jsonc`. No
`wrangler hyperdrive update` was needed: the config was created fresh
with the current connector password (the update step only applies when
a config already exists from before phase-a, as in step 16's recovery).
Then `wrangler secret put` for fresh production `BETTER_AUTH_SECRET` +
`REQUEST_STATE_HMAC_KEY` (piped, never printed), D1 auth migrations
applied `--remote` (0000 + 0001), redeployed, live `/mcp` verified
51/51.

## Live

- Worker: https://learn-mcp-step-17.caruseibu.workers.dev — deployed
  version `54fcbaa4-3617-479f-806b-1b11acf6f526` (Dec 6 ~01:48 PKT).
  Bindings: REPORT_WORKFLOW, USER_STATE + COMPANY_EVENTS DOs, SETTINGS
  KV, ORDER_IMPORTS + EVENT_QUEUE producers/consumers, DB D1
  learn-mcp-step-17-auth, HYPERDRIVE
  (`2b8fd8a31d66488f8c2c2fbbdc6375bb`), AI, BETTER_AUTH_URL.
- `/mcp` verify: **51/51 checks PASS** (live-verify run 5, Dec 6 ~02:00 PKT).
- Commit / tag: done — committed `f3647e1`, tagged `step-17-done`,
  pushed to fork staging/main (verified live: staging/main =
  f3647e161618863f5728e3f0c106d29a860f8148, tag = same, fork main
  2201172 untouched).

## Pending Carlo (human-only)

- Manual eval pass in claude.ai / Claude Desktop / ChatGPT (see "$0 route").
- Tool-overlap decisions 1–6 above.
- Step 17 defence — Carlo's voice, human-only, not written here.
- The Claude choice-only eval (part b) needs an Anthropic API key, or
  it waits for the manual pass.

## Step 18 prep (after this step is tagged)

- Neon: delete the step-17 branch (the just-completed leaf), create
  step-18 from step-11. Fetch the new connection string live from the
  Neon console via a parent browser task; never record it.
- D1: delete `learn-mcp-step-08-auth` (10/10 rule).
- Hyperdrive: delete the step-17 config first, create the step-18
  config AFTER the final phase-a run.
- Then respawn a step-18 finisher; continue 18–20 the same way; prep
  21 (scaffold + CLIENT.md template + demo plan; the capstone needs a
  real client).
- Branch expiry: the step-17 branch expires **2026-12-06 21:15 PKT** —
  migrate + phase-a + deploy must land before then.

## Reflection
- Tests and evals prove a step; the retrieval eval, the architecture check, and the live verify each catch a different class of mistake.
- The approval card, not the code, was the bottleneck — a timed-out card cost more than any bug.
- Next time: raise cards only when someone is watching, and have the push retry ready before the build ends.
