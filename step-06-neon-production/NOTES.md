# Step 06 — Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security — NOTES.md

**Live `/mcp` URL:** https://learn-mcp-step-06.caruseibu.workers.dev/mcp
(deployed 2026-12-04 ~03:05 PKT, version
ab0b50ea-ab52-4d8c-896f-07b23959066f; **redeployed ~03:12 PKT,
version 823c6479-c06d-400b-8566-08f6001ff002**, after the
`BETTER_AUTH_URL` fix below). Workers.dev subdomain
`caruseibu` registered on the account the same morning (needed
before any Worker could get a public URL). Hyperdrive config
`learn-mcp-step-06` id 2df240733e5b4e638d0026792ba45169, query
caching OFF, in front of the `step-06` Neon branch as
`stockroom_connector`. Local dev still on `http://localhost:8793/mcp`.

**Update 2026-12-04 ~03:00 PKT (real-Neon verification, dev branch):**
`npm test` on real Neon (step-06-dev branch) — **59/59 PASSED, 0
skipped** (4 files: auth 9, sales 16, cimd-fetch 11, production 23).
Migrations 004–005 applied to step-06-dev; RLS enabled + forced on
6 tables, 6 `tenant_isolation` policies, connector role
`rolbypassrls = false`; per-company counts exact (flat 28 ·
customers 5 · categories 3 · products 9 · orders 27 · order_items 27;
flat revenue 952400.00, normalized 949900.00, gap 2500.00).
Three test bugs found and fixed on the real-Neon run (all in the
tests, not in the server): (1) company B's fixture had no category,
so its product insert selected nothing and the order_items insert
failed its `(org_id, product_id)` FK — the test now seeds a B
category first; (2) the data-matrix test timed out at the 5s default
— it makes 5 live-worker calls, so it now has a 60s timeout; (3) the
Neon owner `neondb_owner` carries `BYPASSRLS`, which skips every
policy even with FORCE, and Neon does not let the owner alter its
own role — so the matrix's direct queries now connect as
`stockroom_connector` (NOBYPASSRLS) via a new `NEON_CONNECTOR_URL`
binding in `vitest.config.ts` (password set out of band, never
recorded, never in git; the owner URL remains the fallback for
local Postgres, where the owner has no BYPASSRLS). The live Worker
tools were never affected — they always connect as the connector
role through Hyperdrive. Bug 3 (removed `org_id` filter) was
demonstrated live: with `o.org_id = $1` removed from
`listOrdersQuery`, the static query check FAILED, then the code was
restored. Bug 2 as a pure tool change (skipping `forTenant` on
`list_orders`) would NOT leak on its own, because the query still
carries `org_id = $1` — defence in depth; the bug-2 demo test
(stripped filter + tenant B) already proves the matrix catches a
query that leans on RLS alone. **Update 2026-12-04 ~03:05 PKT (step-06 branch + deploy):**
migrations 004–005 applied to the `step-06` branch
(br-fragrant-mouse-bd6z1qp2): 6 tables RLS enabled + forced,
6 `tenant_isolation` policies, connector role NOBYPASSRLS /
NOLOGIN. Per-company counts on that branch: 3 orgs, each 27
orders / 5 customers / 9 products (one org has a 10th product,
the Never-Ordered test widget from step-05 testing), flat 28
per org with revenue 952400.00 — the branch inherited the
step-05 test orgs, so totals are multiples, not a failure.
Connector password set out of band on the `step-06` branch
(fresh random, never recorded). Hyperdrive created with
caching OFF (see top line for the id). Deploy: first attempt
uploaded the Worker but exited 1 — the account had no
workers.dev subdomain, so no public URL could be assigned;
registered subdomain `caruseibu` via the Cloudflare API and
re-deployed successfully. Wrangler auth both times via
`CLOUDFLARE_API_TOKEN` from the custom.cloudflare surrogate
(held only in the run's process env, never written to a file).
Still to do: live `/mcp` verification in the browser (401,
OAuth flow, 7 tools, list_orders / get_sales_summary /
create_order through Hyperdrive), Claude + ChatGPT test +
screenshots, then commit + tag `step-06-done`.

**Update 2026-12-04 ~03:15 PKT (live `/mcp` verification, deployed
worker — SUPERSEDES the "still to do" above except Claude/ChatGPT):**
`BETTER_AUTH_URL` was NOT set on the deployed Worker, so the
discovery doc advertised `http://localhost/mcp` (resource) and
`http://localhost/api/auth` (authorization server) — no remote
client could sign in. Fixed by adding
`"vars": { "BETTER_AUTH_URL": "https://learn-mcp-step-06.caruseibu.workers.dev" }`
to `wrangler.jsonc` and redeploying (version
823c6479-c06d-400b-8566-08f6001ff002). Note: the first fetch after
the redeploy still showed `localhost` — the protected-resource
document is served with `Cache-Control: public, max-age=15,
stale-while-revalidate=15`, so the edge cache held the old copy
for ~15s; a fresh fetch then showed the live resource and
authorization server. **Full real OAuth flow with curl against
the live URL:** sign-up created user
`a5OOalAzwhd6pO6bEZoK1npmMSrzftVN`
(step06-live-1796335918@example.com) and the sign-up hook created
their personal company `gNTcLJ8xB2R4PhytPUh65axfvTp6sAyL`
("Step06 Live Test's company", 1 admin member — verified both
via `list_company_members` and directly in live D1); the test
OAuth client `test-oauth-client` was inserted directly into the
live D1 `oauth_client` table (`token_endpoint_auth_method='none'`,
`require_pkce=1`, redirect `http://localhost:8080/callback`) with
an `oauth_client_resource` link to the live `/mcp` resource (the
resource row already existed in live D1); authorize (PKCE S256)
→ consent → token exchange issued a real access token (`typ:
at+jwt`, `alg: EdDSA`, `kid:
8Ka7aioeOCZ4tz6BuCD2eMAOeldLQYtm`, scope `openid profile email
offline_access`, `expires_in` 3600, plus refresh + id tokens;
`aud` = [live `/mcp`, live userinfo], `iss` = live `/api/auth`,
`sub` = the test user, `azp` = `test-oauth-client`). Two live-test
notes: (1) the session cookie is
`__Secure-better-auth.session_token` on HTTPS — the bare token
from the sign-up response is NOT accepted as a cookie; sign in
properly and use the cookie jar; (2) the same two curl gotchas as
local: the authorize request MUST carry the `resource` param, and
`/mcp` needs `Accept: application/json, text/event-stream`.
**With that token, through Hyperdrive:** `tools/list` returned
exactly the 7 tools; `list_company_members` returned the company
above; demo data copied into the test org with
`db/seed/copy-demo-to-my-company.sql` (customers 5, products 9,
orders 27, items 27 — exact demo counts); `list_orders` returned
20 orders on the first page; `get_sales_summary` with
`groupBy=month` returned 12 monthly rows, total revenue
949900.00 (matches the normalized total; flat 952400.00, gap
2500.00); `create_order` for Ali Raza, 2× Ergonomic Chair,
created order `64411620-2c3e-4a37-ab32-33193457adbd`, total
37000.00, status completed — and a fresh `list_orders` page
shows the new order first, read-back confirmed. Unauthenticated
`POST /mcp` → 401 `-32000 "missing authorization header"` (verified
before the redeploy; the gate is unchanged by it).

**Update 2026-12-04 ~02:33 PKT (Cloudflare side, verified live):** the
Cloudflare API token now works — `wrangler whoami` authenticates as
caruseibu@gmail.com, account "Caruseibu@gmail.com's Account". D1
database `learn-mcp-step-06-auth` CREATED (id
347533df-cd2d-4ff7-95b8-5fb0b3ae061e, region WNAM, 1/10 D1 used),
auth migration `0000_dashing_toad_men.sql` applied `--remote` (45
commands executed), and a fresh production `BETTER_AUTH_SECRET`
(generated in-process, never the local dev secret, never recorded)
uploaded with `wrangler secret put` to Worker `learn-mcp-step-06`.
`wrangler.jsonc` now carries the real D1 id instead of the
`00000000-...` placeholder. The Hyperdrive 403 from this update is
superseded — Carlo updated the token with all permissions at
02:50 PKT and Hyperdrive list now returns 200.

## What was built

Step 05's server, re-based per "Copying a step" in AGENTS.md and made
production-ready in `step-06-neon-production/`. Worker name
`learn-mcp-step-06`, own D1 database `learn-mcp-step-06-auth`
(placeholder id until created after login), `compatibility_date`
2026-12-03 (today in UTC), `BETTER_AUTH_URL` on port 8793 (confirmed
free — nothing was listening on 8791–8793).

- **Re-base onto finished step 05 — and the copy was stale.** The prep
  copy in this folder predated step 05's live verification (2026-12-04
  ~00:52 PKT), so four files were synced from the verified step-05
  commit before any step-06 work: `src/index.ts` (the `limit` `.min(1)`
  fix the real-DB run found), `vitest.config.ts` (NEON_URL /
  NEON_TEST_URL passed via `miniflare.bindings`, because the plugin's
  `vars` field does not reach the test worker), `test/sales.test.ts`
  (the probe-gated "fails cleanly" test and the `describe.skipIf`
  real-DB block with in-test seeding), and
  `db/seed/copy-demo-to-my-company.sql` (the flat-table copy).
  `test/raw-imports.d.ts` was also missing from the copy and restored
  from the commit — without it `npm run typecheck` failed on the
  `*.sql?raw` import in both sales and production tests.
- **Renames (DESIGN.md §1).** Worker, package name/description, D1
  database, server name, `BETTER_AUTH_URL` port 8793, fresh
  `BETTER_AUTH_SECRET` (generated with `openssl rand -hex 32` into the
  git-ignored `.dev.vars`), fresh `.dev.vars` from the updated example.
  `npm install` regenerated `package-lock.json`; `npm run typecheck`
  regenerated `worker-configuration.d.ts`.
- **Hyperdrive (`src/neon.ts`).** The Worker resolves its connection
  string with `resolveConnectionString()`: the `HYPERDRIVE` binding's
  connection string wins when bound; `NEON_URL` is the fallback for
  local dev and tests. `wrangler.jsonc` carries the Hyperdrive block
  COMMENTED OUT (no config exists yet — a live binding with a fake id
  would break `wrangler types`/dev) with the exact JSON to uncomment
  once `wrangler hyperdrive create` has run against the `step-06`
  branch with query caching OFF. `NEON_URL` is now the *owner*
  connection string only (migration runner + hand-run psql); the
  deployed Worker must never get it as a secret, and any temporary
  `DATABASE_URL` secret is deleted once Hyperdrive is bound. The `/`
  status line reports the connection source (Hyperdrive vs direct
  NEON_URL fallback).
- **`forTenant(env, orgId, fn)` (`src/neon.ts`).** The one helper that
  opens a transaction or sets the tenant. It checks out one client
  from a single-client `pg` Pool built on the resolved connection
  string (the Hyperdrive + pg pattern from the Cloudflare docs),
  runs `BEGIN`, then `SELECT set_config('app.tenant_id', $1, true)`
  with the org from the verified token as a parameter, runs the tool's
  queries on that client, and `COMMIT`s (or `ROLLBACK`s on any error).
  The `true` makes the setting local to the transaction, so a pooled
  connection never carries one call's company into the next. Tools
  never import `pg` and never set the tenant themselves.
  `describe_schema` is the deliberate exception: it reads
  `information_schema` (the catalog, not business rows) through the
  old one-shot `queryNeon`, with no tenant setting.
- **Three new tools (`src/index.ts`, all fixed SQL, org from the token).**
  - `list_orders` — filters (date range, customer, product, status)
    and keyset (cursor) pagination: the cursor is an opaque base64url
    encoding of the last row's `(order_date, order_id)`, never a row
    number or offset. The query fetches `pageSize + 1` rows so the
    handler knows whether another page exists. Each row carries its
    line count and total, not its lines, so responses stay small.
    Default limit 20, max 50. `readOnlyHint: true`.
  - `get_sales_summary` — totals by month, product or customer,
    reusing the step-05 question queries (`monthly_revenue`,
    `top_products`, `best_customers`) and the same revenue definition
    (`SUM(quantity * unit_price)`). `readOnlyHint: true`.
  - `create_order` — validated, one transaction inside `forTenant`:
    check the customer exists, read every product's `current_price`,
    insert the order (`status = 'completed'`, today's date), insert
    one `order_items` row per line copying `current_price` into
    `unit_price` (frozen at write time, never synced afterwards).
    `readOnlyHint: false`, `destructiveHint: false`. Validation
    failures return a clear `isError` message, and the "not found"
    message is identical whether the id is missing or belongs to
    another company. Known limit, recorded not hidden: no idempotency
    key in this step (step 12's work) — a retried call creates a
    second order.
  - `answer_business_question` and `compare_designs` keep their
    contracts and now run inside `forTenant` too.
- **Migrations 004 + 005 (`db/migrations/`, down-migrations in `down/`).**
  - `004` creates the least-privilege role `stockroom_connector` in
    SQL — `NOLOGIN NOBYPASSRLS`, never in the console (which would
    give it `BYPASSRLS`) — with `SELECT/INSERT/UPDATE/DELETE` on the
    five business tables, `SELECT` on `staging.flat_sales`, `USAGE`
    on the schemas. No `CREATE`, no schema changes. The role is
    `NOLOGIN` with NO password in the file: a password in a committed
    migration would be a secret in git. The operator sets it out of
    band when creating the Hyperdrive config.
  - `005` enables + forces RLS on the five business tables AND
    `staging.flat_sales` (it carries `org_id` and `compare_designs`
    reads it — without the policy that tool would rely on discipline
    alone; `staging.unmigrated_rows` is left out: a quarantine log,
    never read by a tool, with no `org_id` to policy on), one
    `tenant_isolation` policy per table (`FOR ALL TO PUBLIC`, `USING`
    and `WITH CHECK` both `org_id =
    current_setting('app.tenant_id', true)`), and `REVOKE TRUNCATE`
    from the connector role and the owner (`CURRENT_USER`) — RLS does
    not apply to `TRUNCATE`. Migrations 001–003 run before 005, so
    the seed data is already in place when the policies turn on.
- **Seed copy rewritten for forced RLS (`db/seed/copy-demo-to-my-company.sql`).**
  One transaction can only ever see ONE company's rows, but this
  script reads company A (demo) and writes company B (target) — a
  single tenant setting cannot do both. So it reads the demo rows into
  TEMP tables while the tenant is the demo company, then switches the
  tenant to the target and writes from the temp tables. The temp
  tables are dropped first, so a second run in the same session works
  too (the first version of this rewrite failed its own re-run check
  on `relation "tmp_seed_customers" already exists` — fixed, not
  hidden). On a database without RLS yet the `set_config` calls are
  harmless and the script behaves as before.
- **Tests (`test/production.test.ts`, new).** Pure checks that run
  without a database (forTenant shape, Hyperdrive-over-NEON_URL
  preference, cursor round-trip + tampered-cursor rejection, list
  pagination defaults/clamps/filters, summary reuse, the static query
  check, create_order validation through the live worker), plus a
  `describe.skipIf(!hasRealDb)` real-DB block: connector role,
  TRUNCATE revokes, RLS counts, the data matrix, the planted-bug
  demonstrations, pagination end to end, and create_order end to end
  (price frozen at write time). The existing sales/auth tests were
  updated for seven tools (six read-only, `create_order` the one
  write).

## Decisions that differ from the DESIGN.md proposal (recorded)

1. `get_sales_summary` has NO `dateFrom`/`dateTo` filters — only
   `groupBy`, `year` (month grouping) and `limit` (product/customer
   groupings). The reused step-05 queries are parameterized by year
   and limit; bolting a date range onto those fixed strings would
   mean rewriting them instead of reusing them. Date-range summaries
   are a step-07+ change if Stockroom asks for them.
2. `staging.flat_sales` IS covered by RLS (the design's
   recommendation, taken): it carries `org_id` and a tool reads it.
3. The query check is the STATIC one (scan every tool query's SQL
   text), not the dynamic BYPASSRLS-role one: it runs with no database
   at all, in the same suite as everything else.
4. `forTenant` uses a single-client `pg` Pool (the documented
   Hyperdrive + pg shape) rather than a bare Client held across the
   transaction — the Pool is created per call and ended in `finally`,
   so the Worker stays stateless.

## Which check catches which bug (README prompt 6)

- **Bug 1 — a policy whose `WITH CHECK` is `true`.** Caught by the
  DATA MATRIX: the matrix's "insert a row with `org_id = B` while
  acting as A" attempt succeeds against the buggy policy. The
  real-DB block demonstrates the mechanism on a scratch table
  (`matrix_probe`): with `WITH CHECK (true)` the insert-as-B
  succeeds; on the real tables (WITH CHECK = the tenant expression)
  the same insert throws. (A policy with NO `WITH CHECK` at all
  would NOT leak — PostgreSQL then checks new rows with `USING`.)
  Demonstrated live on real PostgreSQL 19.0 via PGlite — see
  Verification, below.
- **Bug 2 — a query outside `forTenant`.** Caught by the DATA MATRIX:
  run on a connection whose tenant is still B, a query that leans on
  RLS alone returns B's rows; the same query through `forTenant` as A
  returns A's rows. The real-DB block demonstrates it by stripping
  the org filter from the `monthly_revenue` query and running it with
  the tenant set to B (B's order appears), then calling the tool as A
  (only A's rows). The planted-bug run itself (temporarily changing a
  tool to skip `forTenant`, watching the matrix fail, reverting) is
  still to be executed on the real Neon test database — the matrix
  test that would catch it is written and waiting.
- **Bug 3 — a tool query with no `org_id` in its `WHERE` clause.**
  NOT caught by the matrix (RLS still hides B's rows, so the tool
  returns A's rows and looks correct). Caught by the STATIC QUERY
  CHECK (`listBusinessQueries` in `src/neon.ts` + the test in
  `test/production.test.ts`): every SELECT touching a business table
  must match `org_id = $N`, every INSERT must carry `org_id` as a
  column. This check runs in the default suite, no database needed —
  24 queries covered (10 normalized + 9 flat + `list_orders` + 4
  `create_order` statements). Neither check alone catches all three.

## How to run, test and deploy

```bash
cd step-06-neon-production
npm install
npm run typecheck   # wrangler types && tsc
npm test            # Vitest, runs in the Workers runtime (offline, remoteBindings: false)
npm run dev         # local Worker on http://localhost:8793 — /mcp is live there
# local D1 (no login needed):
wrangler d1 migrations apply learn-mcp-step-06-auth --local
# after the Neon account/branches exist (step-06 branch cut from step-05):
npm run db:migrate  # applies db/migrations/000–005 to NEON_URL (env or .dev.vars)
# real-DB tests: NEON_URL and NEON_TEST_URL to the SAME throwaway test
# database, migrations applied, then npm test (real-DB block un-skips)
# after login:
wrangler d1 create learn-mcp-step-06-auth            # put the id in wrangler.jsonc
wrangler d1 migrations apply learn-mcp-step-06-auth --remote
wrangler secret put BETTER_AUTH_SECRET
# set the connector role's password out of band, then:
wrangler hyperdrive create <name> --connection-string=...   # query caching OFF
# uncomment the hyperdrive block in wrangler.jsonc with the real id
npm run deploy      # needs `wrangler login` (Cloudflare account) — not done yet
```

## Verification (all live, 2026-12-03/04)

- `npm run typecheck` — PASSED (exit 0). `wrangler types` regenerated
  `worker-configuration.d.ts` (D1 `DB` plus `BETTER_AUTH_SECRET` /
  `BETTER_AUTH_URL`, no `HYPERDRIVE` binding yet — the block is
  commented out, see above).
- `npm test` — PASSED: 44 tests in 4 files, 15 skipped (see below).
  `test/cimd-fetch.test.ts` 11 tests (unchanged); `test/auth.test.ts`
  9 tests (seven step-06 tools listed, notes tools gone, member vs
  admin); `test/sales.test.ts` 16 tests (seven tools, six read-only,
  the probe-gated "fails cleanly" test now also covers the three new
  tools, Zod rejections); `test/production.test.ts` 8 pure tests — the
  forTenant shape, connection-source preference, cursor round-trip
  and tampered-cursor rejection, pagination defaults/clamps/filters,
  summary reuse, the static query check (24 queries), and
  create_order validation (empty items, quantity 0/1001, non-UUID,
  51 items, bad cursor, bad groupBy) through the live worker.
  The 15 skipped are the real-DB blocks (6 in sales, 9 in
  production) — they need `NEON_TEST_URL`.
- **Real-Neon run, 2026-12-04 ~03:00 PKT — SUPERSEDES the line
  above:** `npm test` against the step-06-dev branch with
  `NEON_URL` + `NEON_TEST_URL` (+ `NEON_CONNECTOR_URL`, see the
  03:00 update at the top) — **59/59 PASSED, 0 skipped**. The
  three test fixes in that update (B category seed, 60s matrix
  timeout, connector-role direct queries) are all in the tests,
  not the server. Bug 3 demonstrated live (removed `org_id`
  filter → static check failed → restored). Bug 2 evaluated:
  skipping `forTenant` alone does not leak for `list_orders`
  because its SQL still filters `org_id = $1`.
- Found while testing (and fixed in the tests, not hidden): my
  first version of the filter test forgot the trailing LIMIT value
  (`pageSize + 1`) in the expected values array — the implementation
  was right, the expectation was short by one.
- `wrangler dev` on port 8793 + curl — all live:
  - `GET /` → step-06 banner + "Neon: NOT configured — bind
    Hyperdrive (query caching off) or set NEON_URL".
  - `GET /.well-known/oauth-protected-resource/mcp` → resource
    `http://localhost:8793/mcp`, authorization server
    `http://localhost:8793/api/auth`.
  - D1 auth migrations applied LOCALLY first
    (`wrangler d1 migrations apply learn-mcp-step-06-auth --local`).
  - **Full real OAuth flow with curl:** sign-up created a user and
    their personal company; the test OAuth client
    (`step06-live-client`) was inserted directly into the local D1
    `oauth_client` table (dynamic client registration is disabled)
    with `token_endpoint_auth_method='none'` and linked to the `/mcp`
    resource; authorize (PKCE S256) → consent → token exchange issued
    a real Bearer access token (701 bytes, scope `openid profile
    email offline_access`, `expires_in` 3600). Two live-test notes,
    both in git-ignored local D1 state only: (1) the authorize
    request MUST carry `resource=http://localhost:8793/mcp` — without
    it the token endpoint issues a 32-char opaque token and `/mcp`
    answers "no token payload"; with it, the 701-byte JWT. (2) curl
    must send `Accept: application/json, text/event-stream` — without
    it `/mcp` answers 406 "Client must accept both application/json
    and text/event-stream"; with it, responses arrive as SSE `data:`
    lines.
  - With that token: `tools/list` returned exactly the seven step-06
    tools with the right annotations (`create_order`
    `readOnlyHint: false, destructiveHint: false`, the rest
    `readOnlyHint: true`); `describe_schema`, `list_orders`,
    `get_sales_summary` each returned a clean `isError` "Neon is not
    configured…" (no crash, no connection string); `create_order`
    with valid UUIDs reached the same "Neon is not configured" error,
    while invalid UUIDs were rejected by Zod first ("customerId must
    be a UUID" — Zod 4's `.uuid()` enforces version/variant, so the
    placeholder `11111111-2222-3333-4444-555555555555` is invalid;
    all-zeros and real v4 UUIDs pass); `list_company_members`
    returned the sign-up user's personal company with 1 admin member.
  - Unauthenticated `POST /mcp` → 401 ("missing authorization
    header").
- MCP Inspector CLI: tried, NOT verified — `npx
  @modelcontextprotocol/inspector --cli` with a config/catalog file
  fails in this environment with its own error (`The "file" argument
  must be of type string. Received undefined`) before ever reaching
  the server. The curl JSON-RPC calls above prove the same surface
  (tools/list + every tool call + auth + 401); the Inspector UI
  (browser) run is still to be done against the live URL.
- **Migrations 000–005 + RLS verified on real PostgreSQL** (PGlite
  19.0, in-process — NOT the Neon branch; Neon is 18.7, and no
  `NEON_URL` exists in this environment, so this is the strongest
  check available here, not a substitute for the Neon run):
  `/tmp/step06-pglite/verify.mjs`, **35/35 checks PASSED**. All six
  migrations apply cleanly; counts exact (flat 28 · unmigrated 1 ·
  customers 5 · categories 3 · products 9 · orders 27 · order_items
  27; flat revenue 952400.00, normalized 949900.00, gap exactly
  2500.00); 6 tables RLS enabled + forced; 6 `tenant_isolation`
  policies; connector role exists with `rolbypassrls = false` and
  `rolcanlogin = false`; the TRUNCATE revokes hold in the ACLs
  (`postgres=arwdxtm`, `stockroom_connector=arwd` — no `D`) AND a
  live `TRUNCATE` as the connector role (via `SET ROLE`) fails; as
  the connector role with no tenant set, 0 orders are visible; the
  two-company matrix passes (reads/updates/deletes of B's rows as A
  all affect 0, insert-as-B fails the `WITH CHECK`, A still sees its
  own 27 orders); the bug-1 demo passes (a scratch table with `WITH
  CHECK (true)` lets the insert-as-B succeed, proving the matrix's
  insert check can see it); the rewritten seed copy works (5/3/9/27/
  27/28 into a fresh org) and its re-run in the same session is a
  no-op (27 orders still). Two script bugs found and fixed during
  this run, both in the scratch verifier (not the migrations): a
  failed INSERT aborts its transaction, so the next query must come
  after a ROLLBACK; and the bug-1 scratch table must be created as
  the owner, because the connector role has no CREATE privilege.
- No credential fragment anywhere in the tree (grep for
  `postgresql://` with a real value: only the `postgresql://...`
  placeholder in `scripts/migrate.mjs`'s usage comment and the
  `<user>:<password>` placeholders in `.dev.vars.example`).
  `NEON_URL` was never present in this environment and was never
  written to any file, git, or this note.

## Honest limitations — what is NOT verified live

- **Real-Neon, Hyperdrive, deploy and live `/mcp` are now all
  verified** (see the 03:00, 03:05 and 03:15 updates at the top):
  59/59 tests on the step-06-dev branch, migrations + RLS on both
  Neon branches, Hyperdrive config live with caching OFF, Worker
  deployed, full OAuth flow and all 7 tools exercised through
  Hyperdrive end to end. One re-verification run of the full
  suite scored 58/59 (one data-matrix direct-query check failed)
  — an environment gap, not a code defect: that run had no
  `NEON_CONNECTOR_URL` set, so the test fell back to the
  `neondb_owner` URL and the owner bypasses RLS. The 59/59 run
  with the connector URL set stands.
- **Claude / ChatGPT testing not done, no screenshots**
  (`claude.png` / `chatgpt.png`) — need live client sessions
  (parent browser tasks); the live URL and a working OAuth flow
  are ready for them.
- **Committed, tagged and pushed 2026-12-04 ~03:20 PKT:**
  commit `47befa7` ("step-06: production data tools on Neon
  (Hyperdrive, RLS, writes), verified live against real Neon +
  deployed Worker", 42 files), tag `step-06-done`, pushed to the
  Jackkaha fork branch `staging/main` via the GitHub REST
  git-database API (reusable script
  `~/workspace/hackathon-mcp/push_step.py`); fork main untouched
  at 2201172, verified live via `git ls-remote`.

## Reflection

- What I learned: row-level security is a second guard, not a replacement — the `WHERE org_id = $1` discipline still has to be in every query, because RLS hides a missing filter instead of exposing it, which is exactly why the static query check exists alongside the data matrix.
- What was hard and how I got past it: the seed copy cannot read one company and write another under forced RLS, and a single tenant setting cannot be both — the temp-table bridge (read as the demo company, write as the target) came from stating the constraint plainly instead of fighting the policy, and PGlite caught the two sharp edges (aborted transactions, same-session temp tables) before Neon ever sees them.
- What I will learn next on my own: multi-tenancy in step 07 — how the per-request tenant context from this step becomes the router that picks a shared or a dedicated database per company.
