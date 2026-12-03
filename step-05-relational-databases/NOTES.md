# Step 05 — Relational Databases and Normal Forms with Neon — NOTES.md

**Live `/mcp` URL:** local only for now — `http://localhost:8792/mcp` (via `npm run dev`).
No public `workers.dev` URL yet: the Cloudflare account exists
(caruseibu@gmail.com, free tier, created by Carlo 2026-12-03), but
`wrangler login` / the API token is still pending (see Honest
limitations). Once login succeeds, create the D1 database, set the
secrets, deploy, and replace this line with the live URL
(`https://learn-mcp-step-05.<subdomain>.workers.dev/mcp`).

## What was built

Step 04's server, re-based per "Copying a step" in AGENTS.md and put on Neon
Postgres for its business data, in `step-05-relational-databases/`. Worker
name `learn-mcp-step-05`, own D1 database `learn-mcp-step-05-auth`
(placeholder id until created after login), `compatibility_date`
2026-12-03, `BETTER_AUTH_URL` on port 8792.

- **Re-base onto finished step 04.** The prep copy in this folder was based
  on step 03 (no `org_id` source). The design files (`db/`, `DESIGN.md`,
  `QUESTIONS.md`, `BLOCKERS.md`) were moved aside, the finished step-04 code
  was copied in flat (source + config only — no `NOTES.md`, no `node_modules`,
  no `.wrangler`, no `.dev.vars`), and the design files were restored. The
  step-05 bootcamp `README.md` was verified intact afterwards (md5
  `0072ace9f173e3b3ee1cc9a225ff5d83`, matches git HEAD).
- **The KV notes tools are gone.** `list_notes`, `get_note`, `create_note`,
  `delete_note`, the `note://` resource and the `summarize_notes` prompt are
  removed, and the `NOTES` KV binding is removed from `wrangler.jsonc`. Auth
  stays in D1 (Better Auth + organization plugin, per-user companies and
  member/admin roles, exactly as in step 04); `list_company_members` is kept.
- **Neon connection (`src/neon.ts`).** `pg` 8.23.1 (+ `@types/pg` 8.23.1,
  dev) is installed; `queryNeon()` creates one `pg` Client per query, with
  an error listener on every Client so a dropped connection is logged
  instead of crashing the request, and closes the client in a `finally`.
  The connection string comes only from `NEON_URL` in the environment
  (Wrangler secret when deployed, `.dev.vars` locally) — never from code,
  never committed, never printed; error messages are scrubbed of any
  `postgresql://…` substring before they reach a tool result.
- **Migrations (`db/migrations/000–003`, from the prep design).** `000`
  tracking table; `001` the flat `staging.flat_sales` table with a year of
  seeded sales (28 rows / 27 orders, demo company `org_demo_stockroom`,
  Jan–Dec 2026) carrying deliberate defects; `002` the normalized 3NF
  tables `customers`, `categories`, `products`, `orders`, `order_items`
  with composite `(org_id, id)` primary keys, foreign keys that include
  `org_id`, CHECK/UNIQUE constraints and a generated `line_total`;
  `003` moves the flat rows into the 3NF tables and quarantines the
  un-splittable multi-product row in `staging.unmigrated_rows`.
  Down-migrations live in `db/migrations/down/` (dev-only, by hand).
- **Migration runner (`scripts/migrate.mjs`, `npm run db:migrate`).**
  Reads `NEON_URL` from the environment or the local `.dev.vars` file,
  creates `schema_migrations` if missing, applies unapplied files in
  numeric order, each in a single transaction with its bookkeeping row,
  skips already-applied versions, and stops at the first failure without
  recording that version. Down-migrations are not run by it.
- **Three read-only tools** (`src/index.ts`, all `readOnlyHint: true`,
  fixed SQL only, org from the verified token never from input):
  - `describe_schema` — tables, columns and keys from
    `information_schema`, restricted to the `public` and `staging`
    schemas, so the model can explain both designs.
  - `answer_business_question` — one of ten named questions (see the
    enum decision below), each a fixed parameterized query scoped with
    `WHERE org_id = $1`. Revenue is always
    `SUM(quantity * unit_price)` — the price actually charged — never
    `products.current_price`.
  - `compare_designs` — runs the same question against
    `staging.flat_sales` and the normalized tables and reports the
    differences and anomalies (row counts, revenue totals, the 2500.00
    quarantined-row gap, the two-cities customer). For
    `products_never_ordered` the flat side is `answerable: false`: a
    product only exists in the flat table if it was ordered.
- **The ten-question enum — decision.** The step README specifies TEN
  questions and names only three (`monthly_revenue`, `top_products`,
  `best_customers`). The other seven are the prep design's proposed set
  (`revenue_by_category`, `orders_by_month`, `average_order_value`,
  `top_customers_by_orders`, `products_never_ordered`, `revenue_by_city`,
  `monthly_top_product`), adopted as-is because they cover the step's
  learning goals — grouping, joins, totals, a window function, and one
  question the flat table cannot answer at all. The enum lives in
  `src/neon.ts` (`QUESTION_NAMES`); changing a name later breaks saved
  prompts. Recorded in `DESIGN.md` §8.
- **Secrets:** `BETTER_AUTH_SECRET` comes only from the environment
  (`.dev.vars` locally — git-ignored — or `wrangler secret put` when
  deployed). `.dev.vars.example` carries placeholders only: a fresh
  `BETTER_AUTH_SECRET` placeholder (never a real value), the new
  `BETTER_AUTH_URL=http://localhost:8792`, and a `NEON_URL` placeholder
  (`postgresql://<user>:<password>@<host>/<database>?sslmode=require`).

## The walkthrough: 1NF → 2NF → 3NF

(Draft from `DESIGN.md` §2 — the counts below are now observed, not
just expected: the migrations ran live against the `step-05` Neon
branch on 2026-12-04 and matched exactly; see Verification — real
Neon database, below.)

### 1NF — one value per cell, no repeating groups

- **Rule:** each cell holds one atomic value; no lists, no
  `product1, product2` columns, no multi-product cells.
- **What breaks it:** `product_name = 'Desk Lamp; Notebook Set'` on
  ORD-2026-028. The row is one order line, but it claims to be two
  products; `quantity = 1` and `unit_price = 2500` cannot be attributed
  to either product, and `SUM(line_total)` silently counts the row once
  while the customer actually bought (or did not buy) two things.
- **Fix in 003:** the row is **not** split — splitting would invent
  data. It is quarantined in `staging.unmigrated_rows` with a reason,
  and every later step skips it. The honest 1NF outcome for a messy
  spreadsheet is "one row per order line, one product per row, and the
  rows that cannot be made atomic are set aside visibly", not a silent
  guess. Everything else in `flat_sales` is already one-value-per-cell.
- **Result:** 27 of 28 rows migrate; the 1 excluded row is reported by
  `compare_designs` as a 2500.00 revenue difference between the designs.

### 2NF — every fact depends on the whole key

- **Rule:** in a table with a composite key, every non-key column must
  depend on the *whole* key, not part of it.
- **What breaks it:** take the flat table's natural key
  `(order_id, product_name)` — one row per order line. `customer_name`,
  `customer_email` and `customer_city` depend only on the customer;
  `category_name` depends only on `product_name`. That is why the same
  customer and the same category are re-stated on every line, and why
  they can disagree with themselves.
- **Fix in 002/003:** split the table so each fact lives with the key
  it depends on: customer facts → `customers`; category facts →
  `categories`; product facts → `products`; order facts → `orders`; and
  the line itself → `order_items`, whose non-key columns genuinely
  depend on the line (quantity and price are properties of *that* line).
- **Result:** a customer is stored once. Changing Bilal Ahmed's city
  means updating one row in `customers`, and every past and future order
  agrees.

### 3NF — no fact depends on another non-key column

- **Rule:** no non-key column may depend on another non-key column; each
  fact is stored once, in the table it describes.
- **What breaks it:** in the flat table, `category_name` depends on
  `product_name` (a non-key column): "Wireless Mouse → Office Supplies"
  is a fact about the product, not about the order line. Likewise
  `customer_city` depends on `customer_email`, not on the order.
- **Fix in 002/003:** `category_name` lives only in `categories`;
  `products` points at it with `(org_id, category_id)`. `customer_city`
  lives only in `customers`.
- **Result:** renaming a category, or moving a product to another
  category, touches one row; no order line can carry a stale copy.

### The copy we keep on purpose

`order_items.unit_price` breaks 3NF deliberately: it duplicates
`products.current_price` at the time of the sale. If the price lived
only in `products`, changing the catalog price would rewrite history
and every past revenue figure would change. The rule for a deliberate
copy is that it is *frozen at write time and never updated afterwards*.
`line_total` is a `GENERATED ALWAYS` column (`quantity * unit_price`),
so a total can never drift from its parts; it is a derivation, not a
second copy.

### The anomalies in the seed (what `compare_designs` shows)

| Anomaly | Concrete example in the seed |
| --- | --- |
| Update anomaly — one fact, two values | Bilal Ahmed / Islamabad Traders: city `Islamabad` on most orders, `Rawalpindi` on ORD-2026-009 |
| Update anomaly — one fact, two values | Wireless Mouse: `unit_price` 3200 on most rows, 2900 on ORD-2026-010 |
| Insert anomaly — cannot record a fact without an unrelated one | No way to add a new product (or customer) without inventing an order; the table's grain is "order line" |
| Delete anomaly — deleting one fact deletes another | Multan Distributors (Omar Sheikh) appears on exactly one order, ORD-2026-022; deleting that order erases the only record the customer exists |
| 1NF violation | ORD-2026-028 stores `'Desk Lamp; Notebook Set'` in one `product_name` cell |

### ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : contains
    products ||--o{ order_items : sold_as
    orders ||--o{ order_items : has
    customers {
        text org_id PK
        uuid customer_id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        uuid category_id PK
        text name
    }
    products {
        text org_id PK
        uuid product_id PK
        uuid category_id FK
        text name
        numeric current_price
    }
    orders {
        text org_id PK
        uuid order_id PK
        uuid customer_id FK
        date order_date
        text status
        text source_order_id
    }
    order_items {
        text org_id PK
        uuid order_item_id PK
        uuid order_id FK
        uuid product_id FK
        int quantity
        numeric unit_price
        numeric line_total
    }
```

## How to run, test and deploy

```bash
cd step-05-relational-databases
npm install
npm run typecheck   # wrangler types && tsc
npm test            # Vitest, runs in the Workers runtime (offline, remoteBindings: false)
npm run dev         # local Worker on http://localhost:8792 — /mcp is live there
# local D1 (no login needed):
wrangler d1 migrations apply learn-mcp-step-05-auth --local
# after the Neon account exists:
npm run db:migrate  # applies db/migrations/000–003 to NEON_URL (env or .dev.vars)
# after login:
wrangler d1 create learn-mcp-step-05-auth            # put the id in wrangler.jsonc
wrangler d1 migrations apply learn-mcp-step-05-auth --remote
wrangler secret put BETTER_AUTH_SECRET
wrangler secret put NEON_URL
npm run deploy      # needs `wrangler login` (Cloudflare account) — not done yet
```

## Verification (all live, 2026-12-03)

- `npm run typecheck` — PASSED (exit 0). `wrangler types` regenerated
  `worker-configuration.d.ts` with the new Env: D1 `DB` plus
  `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL`, no `NOTES` binding.
- `npm test` — PASSED: 30 tests in 3 files, 6 skipped (see below).
  `test/cimd-fetch.test.ts` 11 tests (unchanged from step 04);
  `test/auth.test.ts` 9 tests (discovery, the 401 gate with unknown-key /
  expired / wrong-audience tokens, personal company at sign-up with role
  admin, the notes tools being gone, member-vs-admin on
  `list_company_members`); `test/sales.test.ts` 16 tests — the fixed-SQL
  contract (exactly ten questions including the three the README names;
  every normalized and flat query scoped to `$1` with the org never
  interpolated into the SQL text; year/limit defaults; revenue from
  `quantity * oi.unit_price`, never `current_price`; flat equivalent
  missing only for `products_never_ordered`) plus live calls through the
  real worker proving the three sales tools fail cleanly with "Neon is
  not configured" and that unknown questions, limit 0 and year 1999 are
  rejected by Zod before any query runs.
- `npm run db:migrate` with no `NEON_URL` — exits 1 with the clear
  "NEON_URL is not set" message (the runner's guard, not a migration).
  `node --check scripts/migrate.mjs` — syntax OK.
- `wrangler dev` on port 8792 + curl — all live:
  - `GET /` → step-05 banner + "Neon: NOT configured — set NEON_URL".
  - `GET /.well-known/oauth-protected-resource/mcp` → resource
    `http://localhost:8792/mcp`, authorization server
    `http://localhost:8792/api/auth`.
  - D1 auth migrations applied LOCALLY first
    (`wrangler d1 migrations apply learn-mcp-step-05-auth --local`, 45
    commands) — without them sign-up answered 500
    (`D1_ERROR: no such table: oauth_client`).
  - **Full real OAuth flow with curl:** sign-up created a user and
    their personal company; authorize (PKCE S256) → consent → token
    exchange issued a real Bearer access token (701 bytes, scope
    `openid profile email offline_access`, `expires_in` 3600). Two
    local-test setup notes, both in git-ignored local D1 state only:
    dynamic client registration is disabled, so the test OAuth client
    (`step05-live-client`) was inserted directly into the local D1
    `oauth_client` table with `wrangler d1 execute --local`, linked to
    the `/mcp` resource in `oauth_client_resource`, and set to
    `token_endpoint_auth_method='none'` (the default
    `client_secret_basic` rejects a no-secret token request with
    `invalid_client`).
  - With that token: `tools/list` returned exactly the four step-05
    tools, all with `readOnlyHint: true`; `describe_schema`,
    `answer_business_question` (`monthly_revenue`, 2026) and
    `compare_designs` (`revenue_by_city`) each returned a clean
    `isError` "Neon is not configured…" (no crash, no connection
    string in the message); `list_company_members` returned the
    sign-up user's personal company with 1 admin member.
  - Unauthenticated `POST /mcp` → 401.
- Found while testing (and fixed in the tests, not hidden): with no
  resources or prompts registered, the MCP SDK answers
  `{"code":-32601,"message":"Method not found"}` for `resources/list`
  and `prompts/list` — the tests now assert that, instead of the empty
  arrays first assumed. Also fixed a test bug of mine: the revenue SQL
  uses the qualified `oi.quantity * oi.unit_price`, not the bare form
  the first assertion looked for.

## Verification — real Neon database (all live, 2026-12-04)

- **Neon account/project/branches (created by Carlo + browser task,
  2026-12-04 ~00:29–00:31 PKT).** Account already existed: Caruse
  (caruseibu@gmail.com), Free plan. Project `square-forest-28692239`
  (AWS US East 2 / Ohio, created 00:05 PKT). Branches `step-05`
  (child of `production`, the project's main branch) and `dev` (child
  of `step-05`), both with data/schema copied, auto-delete Never.
  The connection string was used only as a shell env var for the
  runs below — never written to any file, git, or this note.
- **Direct Postgres was blocked first, then unblocked.** At 00:32 PKT
  the VM's egress layer refused direct TCP to Neon:5432 ("Database
  connections is turned off for this assistant"). Carlo turned the
  permission on (Muse Settings → Permissions → Direct network
  protocols → databases, Deny → Ask, ~00:42 PKT); the very next probe
  connected: PostgreSQL 18.7, database `neondb`, role `neondb_owner`.
- **`npm run db:migrate` (env var only) — PASSED.** All four
  migrations applied on the `step-05` branch: `000_schema_migrations`,
  `001_create_staging_flat_sales`, `002_create_normalized_tables`,
  `003_migrate_flat_to_normalized`. Verification counts observed,
  exactly as `db/migrations/README.md` requires: flat_sales 28 ·
  unmigrated_rows 1 · customers 5 · categories 3 · products 9 ·
  orders 27 · order_items 27; flat revenue 952400.00, normalized
  revenue 949900.00, gap exactly 2500.00 (ORD-2026-028).
- **`npm test` with `NEON_URL` + `NEON_TEST_URL` (env vars only) —
  PASSED: 36/36, 0 skipped.** All six real-DB tests now run, against
  the `step-05` branch: `describe_schema` lists the 3NF tables and
  the flat table; `monthly_revenue` returns 12 months for 2026;
  `compare_designs` finds the 2500.00 quarantined-row gap;
  `compare_designs` surfaces the Rawalpindi two-cities anomaly on
  `revenue_by_city`; `products_never_ordered` is unanswerable from
  the flat table while the normalized side returns rows; a second
  company sees none of the first company's rows. `npm run typecheck`
  also PASSED.
- **What the real-DB run forced (all fixed, not hidden):**
  - The `@cloudflare/vitest-plugin` `miniflare.vars` field does NOT
    reach the test worker's env in this plugin version (1.10.2) — a
    run with vars set still skipped the real-DB block. The URLs are
    now passed via `miniflare.bindings` (the channel `TEST_MIGRATIONS`
    already proved), from `process.env` only, in `vitest.config.ts`.
  - The "fails cleanly when Neon is not configured" test contradicted
    a configured run, so it now probes first and asserts only the
    behaviour that applies; the real-DB block is `describe.skipIf`
    on `NEON_TEST_URL`, so the default run still passes 30/36 with
    6 skipped (verified live after the change).
  - The seed script (`db/seed/copy-demo-to-my-company.sql`) copied
    only the normalized tables, so `compare_designs`' flat side saw
    0 rows for the test user's org. The flat-table copy was added to
    the seed file (identity `row_id` excluded, whole insert a no-op
    once any flat row exists for the org, so re-runs are safe).
  - The demo data orders all 9 of its products, so
    `products_never_ordered` could never return a row from demo data
    alone. The test's `beforeAll` now inserts one clearly-named
    fixture product (`Never-Ordered Test Widget`, no order items) into
    the test user's org only — the migration/demo counts are
    untouched, and no revenue/count test sees it.
  - Real bug found by the configured run: the `limit` input schema
    had `.int("limit must be at least 1")` but no `.min(1)`, so
    `limit: 0` passed validation and returned 0 rows. Fixed in
    `src/index.ts`: `.int("limit must be a whole number").min(1,
    "limit must be at least 1")`.
  - Noise, not a failure: the workerd test run logs "Neon client
    error: TypeError: This socket has been closed" on stderr when the
    `pg-cloudflare` sockets are torn down — the error listener logs
    dropped connections instead of crashing, exactly as designed.
- **Unconfigured mode re-verified after the changes:** `npm test`
  with no env vars — PASSED 30/36, 6 skipped. No credential fragment
  anywhere in the tree (grep for the password fragment: no matches).

## Honest limitations — what is NOT verified live
- **No live deploy yet.** The Cloudflare account exists, but
  `wrangler login` / the API token is still pending. So all of this
  still needs doing: `wrangler login`; `wrangler d1 create
  learn-mcp-step-05-auth` (real database id); `wrangler d1 migrations
  apply … --remote`; `wrangler secret put BETTER_AUTH_SECRET` (fresh
  production secret, never the local dev one); `wrangler secret put
  NEON_URL`; `npm run deploy`; then replace the URL at the top of
  this file. The worker's Neon queries have been proven in tests
  (local worker, real Neon), not yet against the deployed worker.
- **No row-level security in this step** (arrives step 06). Isolation
  is the composite `(org_id, id)` keys plus disciplined
  `WHERE org_id = $1` filtering. Do not describe this step as
  production-hardened.
- **Claude / ChatGPT testing not done, no screenshots**
  (`claude.png` / `chatgpt.png`) — need the live URL and live client
  sessions.

## Reflection

- What I learned: a relational design is a set of promises enforced by the schema — composite (org_id, id) keys make cross-tenant joins fail instead of silently leaking, and fixed SQL behind tools means the model can ask business questions without ever being trusted with SQL.
- What was hard and how I got past it: the live OAuth proof fought back three times (missing local D1 tables, dynamic client registration disabled, then the client's token auth method) — each one yielded to reading the actual error and the Better Auth schema instead of guessing, and the token at the end proved the re-based server is real, not just test-shaped.
- What I will learn next on my own: Neon in step 06 — Hyperdrive, row-level security, and what changes when the read-only tools become writes.
