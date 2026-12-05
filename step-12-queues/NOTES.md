# Step 12: Background Work with Queues

**Live server:** https://learn-mcp-step-12.caruseibu.workers.dev/mcp
(Worker `learn-mcp-step-12`, deployed version `bd8c73f5-17d9-4b7a-90c3-236c57e711be`,
D1 `learn-mcp-step-12-auth` 08eec7a6-81f5-4d54-b04f-4d3df612944f,
KV `learn-mcp-step-12-settings` db887482d22f42d5953fc87fd626201d,
Hyperdrive `learn-mcp-step-12` 4c377a898cb8466480549223523f1ac0 (caching OFF),
queues `learn-mcp-step-12-order-imports` 55f998a772b64f0baffd5b3cc56480b8
and `learn-mcp-step-12-order-imports-dlq` bd28f8c1a815450ebca6d2c0e0de1fd7)

**Status: DONE — committed, tagged `step-12-done`, pushed to the fork's
`staging/main`.** Neon branch `step-12` only (no step-12-dev — Neon was
10/10, step-11-dev was the only deletable leaf, so step 12 runs unified
on the step-12 branch: NEON_URL == NEON_TEST_URL). Migrate 000–010
applied, full tests green, Hyperdrive bound, live /mcp verification
22/22 with a live import run. Claude/ChatGPT screenshots + queue/DLQ
dashboard inspection remain parent browser work (see Open items).

## What this step adds

- **`bulk_import_orders`** (write, rate-limited): CSV text, header
  exactly `customer_name,product_name,quantity`, one order per row
  (customer name, product name, quantity 1–1000). Validates the header
  + size, records the import in a Neon `imports` table, splits valid
  rows into batches of 50, sends them to the
  `learn-mcp-step-12-order-imports` queue — each message wrapped in the
  step-07 tenant envelope — and returns the import ID at once.
  **23 tools total, 13 read-only, 10 write.**
- **`get_import_status`** (read-only): rows done / failed with reasons /
  finished?, for the signed-in user's imports only (RLS enforces it —
  a foreign import reads as missing). At most 10 failure reasons inline.
- **Queue consumer** in the same Worker (`export default { fetch,
  queue }`): validates rows, reads the company/user from the envelope,
  checks the import belongs to that company, re-checks in D1 that the
  starter is still a member (importing is member-level, like
  `create_order` — only a REMOVED user is refused), stops the import
  and marks it `refused` with a reason if not, inserts valid orders
  through the step-07 tenant router (RLS applies), records failed rows
  with a reason. Idempotent via (import ID, row number).
- **DLQ consumer** on the same Worker: marks each of its messages'
  rows failed with the retry-exhausted reason, so an import whose
  messages ran out of retries still finishes instead of waiting forever.
- **Tables (migration 010)**: `imports` (id, org_id, user_id, name,
  status pending/processing/done/refused, total/done/failed rows,
  refused_reason) + `import_rows` (org_id, import_id, row_number,
  order_id, status claimed/done/failed, reason; PK
  (org_id, import_id, row_number)). Both RLS ENABLED + FORCED +
  `tenant_isolation`, connector grants SELECT/INSERT/UPDATE/DELETE,
  TRUNCATE revoked. RLS count 10 → 12 tables/policies.
- **CSV parser** (`src/csv.ts`): real parser (quoted fields, `""`
  escapes, `\r\n`, blank lines ignored), not a comma split. Limits:
  100,000 chars, 500 rows per import, batches of 50. Shape-invalid
  rows are recorded as failed rows immediately and the import proceeds
  with the valid rows; a wrong header / too-long / too-many-rows CSV
  refuses the whole import before anything is recorded. An import
  whose every row failed shape validation is marked `done` at once —
  no message will ever arrive for it.

## Decisions

- **D1 (auth)**: `learn-mcp-step-12-auth` (DB #9 of 10), auth migrations
  applied `--remote`. KV `learn-mcp-step-12-settings`. Fresh production
  `BETTER_AUTH_SECRET` uploaded (generated in-process, piped, never
  printed); local `.dev.vars` has a different fresh secret.
- **Queues created via Wrangler** (`wrangler queues create`) — the
  plain command infers the account from the API token, no flag needed
  (Q3 answered). Producer binding `ORDER_IMPORTS`; consumers:
  imports queue `max_batch_size 5, max_batch_timeout 5, max_retries 3,
  retry_delay 10, max_concurrency 1` + DLQ; DLQ queue `max_batch_size
  5`. `max_concurrency 1` keeps one import's batches in order, so the
  done/failed counters can never race. Deploy output confirms: Producer
  + Consumer + Consumer for the DLQ.
- **Idempotency**: claim + order + mark-done + bump done_rows in ONE
  transaction (`INSERT ... ON CONFLICT DO NOTHING` on import_rows).
  A transient failure rolls the claim back too, so a retry re-claims
  cleanly; a committed claim makes a retry skip silently. Failed rows
  use the same ON CONFLICT DO NOTHING, so a retried message never
  double-counts.
- **Retry vs no-retry**: transient Neon/Hyperdrive errors retry the
  single message (`message.retry()`; after 3 retries → DLQ). Bad rows,
  missing/foreign imports, removed starters and refused imports never
  retry — they fail the same way forever. Data errors are recognised
  by message (`not found`, `does not belong`, `must be`, `invalid`,
  `no … named`, `more than one … named`); everything else retries.
- **Refusal marks every unprocessed row**: `INSERT ... SELECT
  generate_series(1, total_rows) ... ON CONFLICT DO NOTHING` — rows
  from batches that have not arrived yet are already failed when they
  do arrive, and are acked as already-finished.
- **Customer/product matched by EXACT name** within the company (the
  CSV has no IDs); 0 or >1 matches → the row fails with a reason.
- **Membership re-check** reads the `member` row from D1 + the tier
  fresh via `resolveTier` (never trusted from the message). The
  refusal itself uses a bookkeeping context (no membership needed —
  the import is already dead; marking rows failed is bookkeeping, not
  a write for the removed user).
- **Tests drive the consumer by importing the Worker's own `queue()`
  handler and calling it in the test isolate** with a
  `createMessageBatch` batch + `createExecutionContext` +
  `getQueueResult`. `SELF.queue` does NOT work in this plugin version
  (1.10.3): the call crosses an isolate boundary and structured clone
  refuses the `QueueController` batch (and the `ORDER_IMPORTS`
  producer binding in env, and any function such as a plain message's
  `ack`/`retry` — verified with throwaway tests). Calling the imported
  handler directly runs the same code the live Worker runs, in-isolate,
  and `getQueueResult` still reads its outcome. Two subtleties: (1)
  `deliver` must read retry from `retryMessages` (per-message
  `message.retry()`), NOT `retryBatch.retry` — the latter only covers
  a whole-batch `retryAll()`, which this handler never calls, so a
  retried message read as `retry: false` and masked a real consumer
  failure; (2) the batch's rows DO survive `createMessageBatch`
  (verified: `batch.messages[0].body.rows` = 5).
- **Product bug found by the consumer tests (fixed in `src/imports.ts`):**
  `lookupCustomerId` / `lookupProductId` selected `SELECT id FROM
  customers/products` — the columns are `customer_id` / `product_id`
  (migration 002), so every row failed with `DatabaseError: column "id"
  does not exist`, the consumer returned "retry" forever and the import
  stayed `processing` with 0 rows. Fixed to `SELECT customer_id AS id`
  / `SELECT product_id AS id` (same alias pattern as the step-11
  durable-objects test fix). The "Neon client error: This socket has
  been closed" lines in test output are pool-teardown noise, not the
  cause — the queries themselves succeed.
- **Q1 (auto-delivery in tests)**: settled by the live import run
  (below) — tool → queue → consumer delivers end to end in production.
  The tests still use explicit delivery and assert on the import row +
  counts, so either behaviour passes.

## Verification (no Neon)

- `npm run typecheck` exit 0. Full suite **96 passed / 40 skipped /
  0 failed** (10 files; step-11 baseline was 86/35 — +10 passing are
  the new import tests: 7 CSV + 3 no-Neon; the 40 skipped include the
  5 real-DB import tests).
- Deploy (pre-Neon): version `f4643e3f-179f-4f7f-b6a4-8f8adeaaf937`
  (producer + both consumers bound).
- Live verification without Neon (throwaway script, deleted after)
  **19/19 PASSED** first run: discovery live /mcp, unauthenticated 401,
  full real OAuth flow (sign-up, sign-in, PKCE authorize → consent →
  token, form-encoded), tools/list exactly 23 with both import tools and
  annotations correct, wrong header refused at the tool, bulk_import
  and get_import_status fail cleanly "Neon is not configured",
  skills/list = shared skill only, resources/list = 5, draft tools
  still listed, list_my_companies returns the personal company (admin).
- Live-check gotcha (script-side, not a product bug): none new — the
  step-11 D1 insert (scopes/identifier/name/link-by-identifier) was
  reused verbatim and worked first time.

## Verification (Neon gate — Dec 5, 2026, all done)

- **Migrate**: the step-12 host approval card (ep-aged-cloud-bd2a9hi6)
  timed out once (~15:41 PKT, nothing applied), was re-raised on Carlo's
  "send again" and tapped ~15:44 PKT; migrate exit 0. Verified:
  11 migrations (000–010), pgvector present, `imports` table RLS enabled
  + forced with a `tenant_isolation` policy, all 10 tenant tables RLS
  enabled + forced.
- **Retrieval eval vs the step-12 branch: 12/12** — answered 10/10,
  abstained 2/2, mean top-1 0.69, threshold 0.55, real bge-m3.
- **Full suite (unified step-12 DB, NEON_URL == NEON_TEST_URL):
  131 passed / 5 skipped / 0 failed (136, 10 files), vitest exit 0.**
  Typecheck exit 0. The 5 skips are by design (premise tests + the
  dedicated-tier test). No-Neon baseline re-run after the fixes:
  **96 passed / 40 skipped / 0 failed** — unchanged. Test-only fixes
  on the way: (1) the 4 "without Neon" premise tests → `it.skipIf(hasRealDb)`
  (step-10/11 precedent); (2) `SELECT id` → `customer_id AS id` /
  `product_id AS id` in the DO real-DB submit test; (3) `list_orders`
  limit 100 → 50 and `orderId` → `order_id`; (4) `beforeAll(discover)`
  in both imports.test.ts describes (the first "without Neon" test used
  to set module-level `discovery`; skipping it starved later tests);
  (5) a duplicate `hasRealDb` declaration in skills.test.ts removed.
  Plus the two fixes above (direct worker.queue delivery + the
  `lookupCustomerId`/`lookupProductId` product bug).
- **Hyperdrive + redeploy**: config `4c377a898cb8466480549223523f1ac0`
  (`learn-mcp-step-12`, step-12 branch, caching OFF,
  stockroom_connector), block in wrangler.jsonc, redeployed version
  `bd8c73f5-17d9-4b7a-90c3-236c57e711be`. Bindings: USER_STATE DO,
  SETTINGS KV, ORDER_IMPORTS queue, DB D1 learn-mcp-step-12-auth,
  HYPERDRIVE, AI, BETTER_AUTH_URL.
- **Live /mcp verification with Neon — 22/22 PASSED** (throwaway script,
  deleted after): unauthenticated POST /mcp = 401; full real OAuth for
  two users (sign-up → pre-registered test-oauth-client — already in the
  step-12 D1, linked to the /mcp resource — → PKCE authorize → consent
  → token; real EdDSA at+jwt, 802 chars; the consent page is JS-driven,
  POST JSON `{ accept, oauth_query }` to `/api/auth/oauth2/consent`);
  tools/list = exactly **23 tools** (incl. bulk_import_orders +
  get_import_status); list_my_companies (personal company, admin);
  demo seed 5/3/9/27/27; list_orders 20 first page; **live import run:
  4-row CSV (2 good, No Such Customer, No Such Product) → import
  finished `done`, 2 done / 2 failed, failures rows 3–4 with reasons
  ("no customer named …" / "no product named …"), orders 27 → 29** —
  this is the Q1 proof that tool → queue → consumer delivers end to
  end; tenant isolation: user B gets "Import not found" for A's import
  and lists 0 orders. DLQ behaviour was NOT triggered live (it would
  need a poisoned message); it is verified by the DLQ test in the suite
  and the DLQ consumer binding in the deploy output.

## Open items (parent's live browser, in order)

1. ~~Neon branch `step-12` from the `step-11` branch (+ `step-12-dev` for
   tests) + NEON_URLs as env vars only.~~ DONE Dec 5 — step-12 only, no
   step-12-dev (Neon 10/10; step-11-dev was the only deletable leaf;
   unified on step-12). Branch br-silent-block-bdwy8zbl, host
   ep-aged-cloud-bd2a9hi6.
2. ~~Migrate 000–010, verify counts + RLS + pgvector.~~ DONE Dec 5
   (card tapped ~15:44 PKT after one timeout; 11 migrations, pgvector,
   imports RLS + forced, 10/10 tenant tables RLS).
3. ~~Full `npm test` with NEON_URL + NEON_TEST_URL (+ enterprise +
   connector) and EMBEDDER=test — expect 136/136, 0 skipped.~~ DONE Dec 5:
   **131 passed / 5 skipped / 0 failed** (the 5 skips are by design).
4. ~~Hyperdrive config (caching OFF) + per-dedicated-DB configs; blocks
   into `wrangler.jsonc`; redeploy.~~ DONE Dec 5 (config
   4c377a898cb8466480549223523f1ac0, version bd8c73f5…).
5. ~~Live /mcp verification with Neon + a LIVE IMPORT RUN.~~ DONE Dec 5 —
   22/22 via script (see above). Remaining: `claude.png` / `chatgpt.png`
   in BOTH clients (parent browser task) — screenshots must show a bulk
   import being started and its status (including failed rows). Also:
   inspect the queue and the DLQ in the Cloudflare dashboard. Sample CSV
   for the live run:
   ```
   customer_name,product_name,quantity
   Bilal Ahmed,Desk Lamp,2
   Bilal Ahmed,Wireless Mouse,1
   No Such Customer,Desk Lamp,1
   Bilal Ahmed,No Such Product,1
   Bilal Ahmed,Desk Lamp,0
   ```
   (3 good rows, 2 unknown names, 1 bad quantity — the bad quantity is
   caught at the tool, the unknown names at consume time.)
6. ~~Commit + tag `step-12-done` + push via `push_step.py` (never
   force-push, never touch fork main 2201172, no PR, no form).~~ DONE
   Dec 5 — see git log.

## Looking ahead: file uploads

In this step the CSV travels as text inside the tool call, so it passes
through the model's context and has to stay small. MCP's File Uploads
extension is an experimental draft (November 2026) in which the server
gives the client an upload target, typically a pre-signed URL, and the
client sends the file there directly over HTTPS, so the bytes never pass
through the model. Anthropic has said Claude will support it soon, first
with a few launch partners. Once clients support uploads,
`bulk_import_orders` would change to: the tool returns a pre-signed
upload URL to a Cloudflare R2 object under an `org:<orgId>:` key (the
same tenant-key rule as every other store), the client uploads the CSV
there, and a second call (or an R2 event) starts the import from the
object instead of from pasted text — the queue, consumer, idempotency
and status reporting would stay exactly as they are. Not built in this
step.

## Reflection

- What I learned: at-least-once delivery means the consumer, not the
  queue, owns correctness — the claim row in one transaction with the
  order is what makes a retried message safe, and the DLQ is only
  useful if something consumes it, otherwise failed work just waits
  four days and vanishes.
- What was hard and how I got past it: two test-harness traps and one
  real product bug. (1) `SELF.queue` cannot carry the
  `createMessageBatch` batch across the test/worker isolate boundary —
  structured clone refuses the `QueueController` (and the producer
  binding, and any function). I read the plugin's own
  `test-internal.mjs`, proved it with a throwaway test, and drive the
  consumer by importing the Worker's own `queue()` handler in the test
  isolate instead. (2) `getQueueResult` reports per-message retries in
  `retryMessages`, not `retryBatch.retry` — reading only the latter
  masked a real failure as `retry: false`. (3) The consumer's
  `lookupCustomerId`/`lookupProductId` selected a non-existent `id`
  column, so every row failed transiently and the import stuck at
  `processing`; a temporary log line in the catch block named the
  `DatabaseError` at once, and the fix is the `customer_id AS id` /
  `product_id AS id` alias. The "socket has been closed" log noise is
  pool teardown, not the cause.
- What I will learn next on my own: how Cloudflare Workflows (step 13)
  keep a long job's ordered steps and waits durable, compared with a
  queue's independent messages.
