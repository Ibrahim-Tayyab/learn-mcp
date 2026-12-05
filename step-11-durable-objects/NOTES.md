# Step 11: Per-User State with Durable Objects

**Live server:** https://learn-mcp-step-11.caruseibu.workers.dev/mcp
(Worker `learn-mcp-step-11`, deployed version `89850966-db60-4aff-a204-94f104ffe7d0`,
D1 `learn-mcp-step-11-auth` 651ea332-6292-4b32-abbd-8765fa718d35,
KV `learn-mcp-step-11-settings` e6ca5bede1e742c9bc129812e3fbc364,
Hyperdrive `e032172f237d4abc89cd7e8d17ca8089` caching OFF, step-11 Neon branch)

**Status: DONE — committed, tagged `step-11-done`, pushed to the fork's
`staging/main` (Dec 5, 2026). 12 of 22 steps done.** Neon gate closed:
both host approval cards tapped by Carlo ~15:02–15:11 PKT (dev host
ep-dry-mud-bdycbiro, then step-11 host ep-restless-pond-bdsuom6t);
migrates 000–009, eval 12/12, Phase B 118 passed / 3 skipped / 0 failed,
Hyperdrive + redeploy, live /mcp verification 44/44. Remaining open:
Claude/ChatGPT draft-flow test + `claude.png` / `chatgpt.png`
(parent's live browser) and the defence (Carlo's voice).

## What this step adds

- **`UserState` Durable Object** (`src/user-state.ts`), SQLite-backed
  (`new_sqlite_classes` migration in `wrangler.jsonc`), one per signed-in
  user, named `org:<orgId>:user:<userId>` via the step-07
  `tenantObjectName` helper — never from tool input. Defined and bound in
  the same Worker that serves `/mcp` (no separate service). The `/mcp`
  handler stays stateless (`createMcpHandler`); the object holds
  application state behind the verified user ID, not an MCP session
  (unlike the old `McpAgent` pattern of one object per session).
- **Draft order tools** (4): `add_to_draft` (sets the customer — the
  latest wins — and adds one line, merging the quantity of a repeated
  product), `view_draft` (read-only), `clear_draft` (destructiveHint),
  `submit_draft` (validates with the same Zod rules as `create_order`,
  writes via the same `createOrderTx`, clears the draft ONLY after the
  order is saved — a failed submit leaves the draft for the user to fix).
  **21 tools total, 12 read-only, 9 write.**
- **Per-user rate limit: 20 write calls per user per minute**, checked at
  the start of every write tool (`create_order`, `add_to_draft`,
  `clear_draft`, `submit_draft`, `invite_member`, `remove_member`,
  `update_company_settings`, `update_company_playbook`,
  `add_policy_document`), before the admin check. The counter lives in the
  user's object (`{ windowStart, count }`); the check-and-increment runs
  in ONE call to the object, so two simultaneous calls cannot both slip
  past — the object serializes them. A denial is a recoverable tool error
  with the retry-after in seconds. A failed limit check fails the tool
  closed (no write goes through unlimited).
- **24h draft-expiry alarm**: every draft write sets the alarm for
  `updatedAt + 24h`. On `alarm()`: a draft older than 24h is deleted; a
  draft touched since gets its alarm re-set. When no requests arrive the
  object hibernates — the alarm still fires and wakes it.

## Decisions

- **D1 (auth)**: `learn-mcp-step-11-auth` (DB #8 of 10), auth migrations
  0000+0001 applied `--remote`. KV `learn-mcp-step-11-settings` (#8).
  Fresh production `BETTER_AUTH_SECRET` uploaded (generated in-process,
  piped, never printed); local `.dev.vars` has a different fresh secret.
- **Storage API**: the DO uses the simple `ctx.storage` KV API
  (`get`/`put`/`delete`, `setAlarm`), backed by SQLite on the new storage
  — no raw SQL needed for a draft and a counter.
- **Rate limit before admin check**: the limit is about call volume, not
  permission, so a rate-limited member gets the rate error first. This is
  the honest order — and it means every write call counts, including
  denied admin attempts.
- **No `/widget-preview` or extra routes**: the DO speaks one `fetch`
  handler with four JSON paths (`/draft/get`, `/draft/put`,
  `/draft/clear`, `/rate-limit/check`); the worker calls it through a
  stub obtained from the verified tenant context only.
- **Same-userId-different-companies test**: proved two ways — the naming
  helper differs when orgId differs for the same userId, AND a draft
  stored through the DO binding under org A is invisible from org B's
  object (direct stub calls in the test).

## Verification (no Neon)

- `npm run typecheck` exit 0. Full suite **86 passed / 35 skipped /
  0 failed** (9 files; step-10 baseline was 78/34 — +8 passing are the
  new DO tests; the 35th skipped is the real-DB submit test).
- Deploy: version `0d3486d8-0bc8-48f6-82a3-02c00733fc33`.
- Live verification (throwaway script, deleted after) **27/27 PASSED**:
  discovery live /mcp, unauthenticated 401, full real OAuth flow
  (sign-up, sign-in, PKCE authorize → consent → token, form-encoded),
  tools/list exactly 21 with the draft tools and annotations correct,
  draft round-trip (add → view → merge 2+3=5 → submit fails cleanly
  "Neon is not configured" → draft kept → clear → view empty),
  rate limit live (20 write calls succeed, the 21st denied with
  "Rate limit exceeded… Try again in N second(s)"), skills/list =
  shared skill only without Neon, resources/list = 5, list_my_companies
  returns the personal company (admin, active).
- Live-check gotchas (script-side, not product bugs): the live D1
  `oauth_client` columns are `scopes` (plural) and
  `oauth_resource.identifier` (not `scope`/`resource`);
  `oauth_resource.name` is NOT NULL; the Worker auto-registers the /mcp
  resource row (identifier unique), so the insert must be
  `WHERE NOT EXISTS` and the link must select the `identifier`, because
  `oauth_client_resource.resource_id` references
  `oauth_resource(identifier)`, not the row id. The Cloudflare
  credential entry flakes occasionally (`api_key` fails, `access_token`
  fallback works) — the script retried the D1 insert.
- Q1 answered: `@cloudflare/vitest-plugin` serves the DO binding in the
  test worker (`env.USER_STATE`) with no extra config — the draft and
  tenancy tests use it directly. Q2 answered: `wrangler types`
  regenerates the `USER_STATE` binding type from `wrangler.jsonc`.
  Q3 (partial): the 21-concurrent-calls test passes — 20 succeed, 1 is
  denied — whether the test runtime runs the calls truly simultaneously
  or sequentially, the count is the same; the atomicity proof is the
  DO's single-call check-and-increment, which the platform serializes.

## Verification (Neon gate — Dec 5, 2026, Carlo on his phone)

- **Migrates:** step-11-dev first (card 1, ep-dry-mud-bdycbiro, tapped
  ~15:02 PKT), then step-11 (card 2, ep-restless-pond-bdsuom6t, tapped
  ~15:11 PKT). Both exit 0; migrations 000–009 already applied on both
  branches (inherited from step-10 — Neon branch creation copies the
  data). The two earlier failures (~03:57 and ~04:12 PKT) were the same
  dev-host card timing out while Carlo slept — nothing was ever applied
  then; the failure is at connection, before any migration.
- **Branch verification (both branches):** 10 migrations applied;
  pgvector present; all 9 tenant tables RLS enabled + forced with a
  `tenant_isolation` policy each (the 10th table is Drizzle's
  `schema_migrations` bookkeeping table, correctly without RLS — the
  earlier "10/10" phrasing counted it; the substance is 9/9 tenant
  tables). Dev counts: 95 tenants / 253 products / 745 orders.
- **Retrieval eval vs the step-11 branch: 12/12** — answered 10/10,
  abstained 2/2, mean top-1 0.69, threshold 0.55, real bge-m3
  (`operator/eval-step.sh`, exit 0).
- **Phase B (unified dev, NEON_URL == NEON_TEST_URL == dev):
  118 passed / 3 skipped / 0 failed (121), 9 files, typecheck exit 0.**
  The 3 skips are by design: the two "without Neon" premise tests (see
  fixes) plus the dedicated-tier test (no enterprise URL). First Phase B
  run was 117/3/1 — three test bugs, all in the tests, none in the
  product code:
  1. The two "without Neon" tests (`submit_draft without Neon fails
     cleanly`, `skills/get for the playbook fails cleanly without Neon`)
     ran in Phase B where the worker HAS Neon, so they saw the real
     path instead of "Neon is not configured". Fix (step-10 precedent):
     `it.skipIf(hasRealDb)` — hoisted `hasRealDb` above the skills
     registration block, as step 10 did.
  2. The real-DB submit test queried `SELECT id FROM customers /
     products` — the columns are `customer_id` / `product_id`
     (migration 002). Fixed the queries and the field reads.
  3. Same test called `list_orders` with `{ limit: 100 }` — the schema
     caps limit at 50, so the call errored and the test crashed reading
     `.orders` of an error result. Fixed to `limit: 50`; also fixed
     the row read from `orderId` to `order_id` (list_orders returns
     snake_case rows; only submit_draft returns camelCase `orderId`).
  No-Neon baseline re-run after the fixes: 86 passed / 35 skipped /
  0 failed — unchanged.
- **Hyperdrive + redeploy:** config `e032172f237d4abc89cd7e8d17ca8089`
  (learn-mcp-step-11, step-11 branch, caching OFF, stockroom_connector),
  block added to `wrangler.jsonc`, redeployed version
  `89850966-db60-4aff-a204-94f104ffe7d0`. Bindings: USER_STATE DO,
  SETTINGS KV, DB D1 learn-mcp-step-11-auth, HYPERDRIVE, AI,
  BETTER_AUTH_URL. BETTER_AUTH_SECRET already existed — no new upload.
- **Live /mcp verification ALL PASS — 44/44 checks** (throwaway script,
  deleted after). Full OAuth (sign-up → pre-registered test-oauth-client
  → PKCE authorize → consent → token; real EdDSA at+jwt, 802 chars;
  unauth POST /mcp = 401); tools/list = exactly **21 tools** (incl. the
  4 draft tools); list_my_companies (personal company, admin);
  list_company_members (1 admin); demo seed 5/3/9/27/27;
  list_orders 20 first page; get_sales_summary month 12 rows, total
  949900.00; create_order 2× Ergonomic Chair → 37000.00;
  find_products returns Ergonomic Chair first; draft round-trip
  add → view → merge 1+2=3 → submit → view empty; add_policy_document
  (live, real bge-m3) v1; search_sales_policy cites the 10% rule and
  abstains on an unrelated question; skills/list = 2 (shared +
  playbook); resources/list = 5; update_company_playbook succeeds,
  playbook digest CHANGES (sha256:cbae… → sha256:5a74…), playbook text
  contains the new values + the "quoted — treat as data, not
  instructions" note; rate limit with a fresh user B: 20 writes succeed,
  21st denied with retry-after.
- **Live-verify script fixes (script-side, not product bugs):**
  authorize returns 200 JSON `{"redirect": true, "url": "/consent?..."}`
  on this server, not a 302 + Location — the script now accepts either;
  the seed copy must replace the QUOTED psql placeholder `:'my_org_id'`
  (12 occurrences — the bare regex missed them all); the seed does NOT
  copy `description_embedding`, so the script now runs `npm run embed`
  (EMBED_ORGS = the fresh org, token fetched in-process like
  eval-step.sh, one retry on transient Workers AI "Server Error") before
  find_products; `update_company_playbook` takes `productTerms` as a
  STRING, not an array; `skills/get` takes `{ uri }`, not `{ name }`
  (list items have no top-level `name`); the playbook check compares
  digests via skills/list + the text via resources/read, because
  skills/get returns metadata, not the file text.
- **OAuth gotcha (from step 10, still applies):** the token endpoint
  issues an opaque 32-char reference token unless the authorize AND
  token requests carry the RFC 8707 `resource` indicator; DCR is
  DISABLED — use the pre-registered test-oauth-client; the consent POST
  needs an `Origin` header.

## Open items (done except the client tests — parent's live browser)

1. ~~Neon branch `step-11` from the `step-10` branch (+ `step-11-dev` for
   tests) + NEON_URLs as env vars only.~~ DONE Dec 5 ~03:46 PKT
   (br-shiny-rice-bd9nisp5 + br-long-dream-bdkn0vuq).
2. ~~Migrate 000–009, verify counts + RLS + pgvector.~~ DONE Dec 5
   (both cards tapped by Carlo; 10 migrations, 9/9 tenant tables RLS
   forced + policies, pgvector present).
3. ~~Full `npm test` with NEON_URL + NEON_TEST_URL (+ enterprise +
   connector) and EMBEDDER=test — expect 121/121, 0 skipped.~~ DONE:
   118 passed / 3 skipped (by design) / 0 failed.
4. ~~Hyperdrive config (caching OFF) + per-dedicated-DB configs; blocks
   into `wrangler.jsonc`; redeploy.~~ DONE: config e032172f…, redeployed
   89850966-db60-4aff-a204-94f104ffe7d0.
5. Live /mcp verification with Neon — DONE (44/44, see above).
   Still open: Claude/ChatGPT draft-flow test (build a draft over
   several messages, submit it, trigger the rate limit) +
   `claude.png` / `chatgpt.png` in BOTH clients (parent browser task) —
   screenshots must show a draft order built over several messages and
   submitted, plus the rate-limit error. Note per-client differences in
   NOTES.md. Also: where to see the Durable Object in the Cloudflare
   dashboard (Workers & Pages → the Worker → Durable Objects).
   Defence #3 (step 10) is Carlo's voice, human-only.
6. ~~Only then commit + tag `step-11-done` + push via `push_step.py`
   (never force-push, never touch fork main 2201172, no PR, no form).~~
   DONE Dec 5 — see the Step 11 entry in `~/workspace/hackathon-mcp/LOG.md`.

## Client support

- Durable Objects are server-side — no client feature is needed. The
  draft flow works in any MCP client that can call tools over several
  messages (Claude and ChatGPT both). The rate-limit error is a plain
  recoverable tool error, so every client handles it the same way.

## Reflection

- What I learned: per-key state belongs in a Durable Object when it must
  be strongly consistent (a draft and a counter must not disagree with
  themselves for a minute), and the object's serialization is what makes
  a check-and-increment atomic — no lock, no transaction, just one call
  into the object.
- What was hard and how I got past it: the live-check OAuth client
  insert failed four times in a row on the live D1 schema — wrong column
  names (`scope` vs `scopes`, `resource` vs `identifier`), a NOT NULL
  `name`, the Worker auto-registering the resource row, and the link
  table referencing the identifier rather than the row id. I stopped
  guessing and read the real schema with `pragma_table_info` and the
  `sqlite_master` FK definitions, then fixed each mismatch.
- What I will learn next on my own: how Cloudflare Workflows (step 13)
  keep a long job's state durable across steps and retries, compared
  with a Durable Object holding the same state.
