# Step 15 — Events (MCP Events extension, transactional outbox + queue publish)

**STATUS: DONE — committed, tagged `step-15-done`, pushed to fork staging/main.**
**Live URL: https://learn-mcp-step-15.caruseibu.workers.dev** (version
644c2eef-ca44-4646-b505-38ec281c01d3). Full suite **172 passed / 13 skipped /
0 failed** (185, 13 files), retrieval eval **12/12**, typecheck exit 0.
Live /mcp verification **34/34 checks PASS**.

**Neon:** step-15 branch br-blue-frog-bd3dn0e6, created from step-11 after
step-14 was deleted (delete-as-you-go; step-14's live URL is dark, accepted).
Migrate applied 010_imports + 011_reports + 012_report_confirmation +
013_event_outbox + 014_event_outbox_seq_grant (000–009 inherited from
step-11). Card tapped by Carlo while he watched. NEON_URL ==
NEON_TEST_URL == step-15 (unified, no step-15-dev — Neon 10/10).

**D1:** `learn-mcp-step-15-auth` already existed — created Dec 4, verified
live via `wrangler d1 list` (D1 is 10/10, step-06-auth through step-15-auth
all exist; database_id ced96d4e-1a35-40f3-a72b-53e11482599c, matches
wrangler.jsonc — no PENDING-D1-CREATION placeholder was present). Auth
migrations applied `--remote` ("No migrations to apply" — already applied),
fresh production `BETTER_AUTH_SECRET` uploaded via `wrangler secret put`.

## What was built

- **Migration 013** (`db/migrations/013_event_outbox.sql` + down): the
  transactional outbox — `event_outbox (org_id, id UUID, seq BIGSERIAL,
  name CHECK order.created / sales.threshold_reached, dedup_key UNIQUE,
  data JSONB, status pending/published/failed, created_at, published_at)`,
  unique index on (org_id, seq), RLS enabled + forced with a
  `tenant_isolation` policy. RLS count 13 → 14 (production.test.ts).
  Grants SELECT/INSERT/UPDATE/DELETE to stockroom_connector; TRUNCATE
  revoked.
- **Migration 014** (`db/migrations/014_event_outbox_seq_grant.sql` + down):
  `GRANT USAGE, SELECT ON SEQUENCE event_outbox_seq_seq TO
  stockroom_connector` — see "Finisher findings" (live bug).
- **Events surface** (`src/events.ts`, `src/company-events.ts`):
  `order.created` (emitted in the same Neon transaction as the order;
  payload is minimal — orderId, total as a NUMBER, customerName; no email,
  address or line detail) and `sales.threshold_reached` (once per month
  per company, `ON CONFLICT DO NOTHING` on
  `threshold:<orgId>:<YYYY-MM>`, threshold from step-07 company settings).
  `events/list`, `events/subscribe` (webhook URL validated: public https
  only — no http, localhost, loopback, private nets or metadata host),
  `events/poll` (opaque cursor = outbox seq; null cursor means "from
  now"), `events/stream` deliberately unimplemented (-32601). Queue
  consumer (`queue()` handler in `src/index.ts`) publishes from the
  outbox: marks rows `published`, retries per message, DLQ after
  exhaustion. `list_recent_events` is the fallback for clients without
  Events support (same rows, same tenant scoping). Tenant isolation
  throughout: outbox writes/reads go through forTenant, subscriptions
  live in the company Durable Object, a foreign subscription id reads as
  "not found" on unsubscribe.
- **Capability + tools** (`src/index.ts`): `initialize` advertises
  `io.modelcontextprotocol/events` (alongside Tasks). Tools/list is now
  **29 tools** (the 3 event tools added: `list_recent_events`,
  `subscribe_to_events`, `unsubscribe_from_events`). Resources/list
  stays 6.
- **Tests** (`test/events.test.ts` + updates in `test/auth.test.ts`,
  `test/sales.test.ts`, `test/production.test.ts`): no-Neon — extension
  advertised, 29 tools (15 read-only), events/list shapes, subscribe
  validation, stream -32601. Real-DB block (skipped without
  NEON_TEST_URL): create_order writes the outbox row in the same
  transaction (poll + list_recent_events see it); publish-twice never
  duplicates the occurrence; threshold fires exactly once per month;
  cross-company poll/list empty + cannot unsubscribe a foreign
  subscription; a same-company member can poll/list; a failed
  create_order leaves no outbox row.

## Client support (re-checked 2026-12-05 — official extension client matrix crawled live, 13:51 UTC; page updated 2026-12-03)

The README's November 2026 note still holds: **no Events support in
Claude yet (web/Desktop/Code all blank) and webhook-only support in
ChatGPT**. The Tasks column is likewise blank for every client except
MCP Inspector (Partial). Other clients listing Events support: OpenCode
(Push), Hermes Agent (Webhook), OpenClaw (Webhook), fast-agent (Poll,
push), Eve (Webhook). The live client test (parent browser work) is the
only thing that proves what Claude/ChatGPT actually do with an event —
record it honestly, and do not claim support for any client until a
client demonstrates it. `list_recent_events` is the fallback that works
in every client.

## Cloudflare resources created live (all verified 2026-12-05)

- KV `learn-mcp-step-15-settings` (**27bf8b1a03e242ab9127148e0011ab17**)
- Queues `learn-mcp-step-15-events` (259c5368b2e24d98970cedd25ce4ff92) +
  `-dlq` (21af9f4539c74e9985c8d7a9b262d992) and
  `learn-mcp-step-15-order-imports` (531b7c141a144438a58f01df84f6107c) +
  `-dlq` (f719430eff744b41998e449948aeb979)
- D1 `learn-mcp-step-15-auth` (**ced96d4e-1a35-40f3-a72b-53e11482599c**) —
  already existed (created Dec 4); auth tables present, incl.
  user/session/member/organization/oauth_client/oauth_client_resource/
  oauth_resource/jwks. Auth migrations applied `--remote`.
- Hyperdrive config **a81c4a759e2241ec947e2b81fdc0c092**
  (learn-mcp-step-15, step-15 branch, caching OFF, stockroom_connector),
  block in wrangler.jsonc. **Hyperdrive was at its 10-config account
  limit** when this step deployed: the retired step-14 config
  7f57b33d3744450aa3ff59ecf7b1723d was deleted first (its branch was
  already deleted and its Worker dark by design; nothing graded is lost)
  — from step 16 on, each new config needs the just-retired step's config
  deleted first, same delete-as-you-go pattern as Neon/D1.
- Worker **learn-mcp-step-15** deployed, version
  **644c2eef-ca44-4646-b505-38ec281c01d3** —
  https://learn-mcp-step-15.caruseibu.workers.dev (REPORT_WORKFLOW,
  SETTINGS KV, ORDER_IMPORTS + EVENT_QUEUE producers/consumers, DB D1,
  HYPERDRIVE, AI, BETTER_AUTH_URL).
- Fresh production BETTER_AUTH_SECRET uploaded via `wrangler secret put`
  (piped, never printed). Local `.dev.vars` has a different fresh secret,
  as always.

## Verification (Phase A + live, 2026-12-05)

- `npm run typecheck` exit 0.
- Retrieval eval **12/12** (10/10 answered, 2/2 abstained, mean top-1 0.69,
  threshold 0.55, real bge-m3 via Workers AI).
- Full suite **172 passed / 13 skipped / 0 failed** (185, 13 files),
  final Phase A run (see "Finisher findings" for the two runs before it).
  The 13 skips are by design (premise tests + dedicated-tier test).
- **Live /mcp verification 34/34 checks PASS** (throwaway script, deleted
  after): GET / = step-15 server; unauth POST /mcp = 401; protected-resource
  + authorization-server discovery 200; full real OAuth for two users
  (sign-up → PKCE authorize → token; real EdDSA at+jwt, 766 chars);
  initialize advertises `io.modelcontextprotocol/events` (+ Tasks);
  tools/list = **29 tools** incl. the 3 event tools; resources/list = **6**;
  demo seed 27 orders / revenue 949900; create_order → `order.created`
  row in the outbox (same txn, total a number) → queue consumer marks it
  `published` → events/poll + list_recent_events show it; threshold
  event fires exactly once on a large order (payload month/total/
  threshold); tenant isolation: Bob's poll/list see none of Alice's
  events, Bob cannot unsubscribe Alice's subscription ("not found"),
  Alice unsubscribes her own.

## Step 15 Neon gate — DONE (2026-12-05)

1. Neon branch step-15 from step-11 (after step-14 was deleted) ✓ —
   branch br-blue-frog-bd3dn0e6, created from step-11. No step-15-dev —
   Neon 10/10. NEON_URLs as env vars only.
2. Migrate 000–014 ✓ (010 + 011 + 012 + 013 + 014 applied; 000–009
   inherited from step-11), RLS 14 tables/policies, pgvector. ✓
3. Full `npm test` with NEON_URL == NEON_TEST_URL — **172/13/0**. ✓
4. D1 already existed (see top) → Hyperdrive config (caching OFF, after
   deleting the retired step-14 config at the 10-config limit), block
   into wrangler.jsonc, redeploy. ✓
5. Live /mcp verification 34/34 ✓ (see Verification). Claude/ChatGPT
   event test + `claude.png` / `chatgpt.png` still open — parent browser
   task. Defence #4 for step 15 is Carlo's voice, human-only.
6. Commit + tag `step-15-done` + push via push_step.py. ✓

## Finisher findings (2026-12-05)

- **Port, not stale copy:** the pre-existing step-15-events folder was
  STALE — it predated the step-13/14 fixes (imports.ts `SELECT id` bug,
  reports.ts wrong JOINs `c.id`/`p.id` + missing org filters +
  RunRefusedError extends Error instead of NonRetryableError with no
  marker, tasks.ts missing the "running" fix, auth.ts missing the
  slug-collision try/catch, test files missing skipIf premise fixes +
  SELF.queue pattern). The real step-15 work was ported onto a fresh copy
  of committed step-14 (migration 013, src/events.ts,
  src/company-events.ts, test/events.test.ts, wrangler.jsonc, README.md,
  .dev.vars.example, .dev.vars); the stale copy was preserved at
  `.step15-old-port/` during the port and deleted after commit.
- **Real product bug found LIVE — outbox sequence grant (migration
  014):** the first live `create_order` failed with "permission denied
  for sequence event_outbox_seq_seq". Migration 013 granted table
  privileges but `seq` is a BIGSERIAL — its implicit sequence needs
  `USAGE, SELECT` too, or every outbox INSERT (and therefore every
  order, same transaction) fails. The test suite never caught it because
  the test database runs as the owner. This is the first sequence in the
  schema — every earlier table uses UUID ids — so no earlier migration
  needed a sequence grant. Fixed with migration 014 (applied live,
  no approval card needed — Hyperdrive already existed).
- **Real product bug found by the test suite — poll `truncated`:** the
  first implementation compared the cursor against the "global" MIN(seq),
  but the poll runs inside forTenant, so RLS scopes that MIN to the
  caller's own rows — and seq is one global sequence, so an org's rows
  are sparse in it (an org whose first event is seq 77 never had rows
  1–76). The formula fired exactly when the cursor predated the org's
  own history — when nothing was missed. It passed once only because the
  first test org's first row happened to be seq 1, then failed on every
  later run (the re-run trap: test orgs accumulate on the shared branch
  because each run gets a fresh local D1). Fixed honestly: `truncated`
  is now always false, with the reasoning in the code comment — no
  cleanup job exists in this step, so no row can have been deleted and
  nothing can have been truncated. A step that adds retention (step 18
  ops item) must introduce a per-org watermark before `truncated` can
  ever be true. Do NOT reintroduce a MIN(seq) comparison.
- **Test-runner fix — Hyperdrive local connection string:** once the
  Hyperdrive block lands in wrangler.jsonc (at deploy time), `npm test`
  fails to start any test worker — "no local hyperdrive connection
  string". The vitest pool needs
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` set; the
  connector URL is the right value (what the Worker uses through
  Hyperdrive in production, least privilege). Added to
  operator/phase-a-step15.sh. Expect the same break from step 16 on
  (each step's phase-a script needs the same line once its Hyperdrive
  block exists).
- **Other fixes found during the port/test runs:** production.test.ts
  RLS policy count 13 → 14; events.test.ts deliverPublish uses direct
  `worker.queue(batch, env)` (SELF.queue is broken — DataCloneError) and
  derives ackAll from `explicitAcks.length === messages.length`
  (getQueueResult's ackAll is a batch-level flag a direct call never
  sets); two premise tests gained `it.skipIf(hasRealDb)`; real-DB
  beforeAll fixed to `SELECT customer_id AS id` / `product_id AS id`;
  8× `expect(isError).toBe(false)` → `toBeUndefined()` (successful MCP
  calls omit isError); `order.created` total coerced to Number (pg
  numerics arrive as strings); poll(null) means "from now" (two tests
  now use cursor "0"); Carol's personal org dropped before adding her
  to Alice's org (resolveTenant picks the oldest membership).
- **Live-verify script fixes (script-side, not product bugs):** the
  OAuth endpoints live under `/api/auth/oauth2/authorize` and
  `/api/auth/oauth2/token` (not `/oauth/...`), and the authorization-server
  discovery doc is at `/api/auth/.well-known/oauth-authorization-server`;
  authorize returns 200 JSON `{"redirect": true, "url": ...}`, not a
  302; `toolError` results carry `isError: true` with text, not a
  JSON-RPC error — check `isError`, not `error`; sign-up emails must be
  unique per run (re-running the script with the same emails 422s);
  `get_sales_summary` takes `{ groupBy: "month", year: 2026 }` and
  returns `totals: { orders, revenue }`. **OAuth resource indicator
  (same as step 14):** without the RFC 8707 `resource` param the token
  endpoint issues a 32-char opaque token (401 on /mcp); with
  `resource=<mcp URL>` in BOTH authorize and token exchange it issues a
  real EdDSA at+jwt, and the client must be linked to the resource via an
  `oauth_client_resource` row.

## Wire shapes (this server's own — the Beta spec fetch was refused 403 on Dec 4; do not repeat that request)

- `events/list` → the two event types with `inputSchema`/`payloadSchema`
  and `delivery: ["poll", "webhook"]`.
- `events/poll { cursor?, name?, limit? }` → `{ events: [{ eventId,
  name, timestamp, data, cursor }], nextCursor, truncated }`.
- `events/subscribe { name, webhookUrl }` → `{ subscriptionId, ... }`;
  `events/unsubscribe { subscriptionId }` → `{ removed: true }`.
- `list_recent_events {}` → `{ events: [{ eventId, name, timestamp,
  data, cursor }], ... }` (same occurrence shape as poll).
- Outbox payloads: `order.created { orderId, total: number,
  customerName }`; `sales.threshold_reached { month: "YYYY-MM", total:
  number, threshold: number, currency }`.

## Known gaps (step 18 ops item unless noted)

- No outbox sweeper: a row that stays `pending` (queue delivery failed
  past retries / DLQ) is never retried except by re-publishing — a
  sweeper belongs to the step-18 ops work, alongside the retention
  watermark `truncated` needs.
- Lexical-only webhook URL validation (no DNS/redirect checks).
- No push events; `events/stream` answers -32601.
- Threshold uses the step-07 `salesThreshold` company setting, not the
  step-10 playbook `sales_target`.

## Reflection

- What I learned: RLS FORCE applies inside the worker's own tenant
  transaction, so a "global" aggregate written inside forTenant is
  silently per-org — the code comment said global and the query believed
  it. And a sequence is a separate object from its table: a migration
  that grants the table but not the sequence passes every test (owner
  bypass) and fails the first real write. Both bugs only exist live,
  which is why the live verify runs after the deploy, not before it.
- What was hard: the `truncated` failure looked like a test bug twice
  (first the formula, then the "fix") before the root cause — global
  sparse sequence + RLS scoping — made the honest answer obvious:
  always false until retention exists.
- What I will learn next on my own: how ChatGPT's webhook-only Events
  support actually behaves against this server (delivery retries,
  signing), from the live client test — that decides whether the webhook
  path needs HMAC or idempotency headers.

## Open items

- [x] D1 (already existed — see top) → Hyperdrive (after deleting the
      retired step-14 config at the 10-config limit) → redeploy → live
      verification 34/34 → commit/tag/push.
- [x] Step 15 Neon gate (above).
- [ ] Live client test: event flow in Claude (no matrix support — expect
      the fallback `list_recent_events` to be what runs) and in ChatGPT
      (webhook-only) — plus `claude.png` / `chatgpt.png` (parent browser
      work). Defence #4 for step 15 is Carlo's voice, human-only.
      Placeholder voice (rehearsal only):
      `~/workspace/hackathon-mcp/defence-scripts/audio/defence-04-roman-urdu-reference-helio-PLACEHOLDER.mp3`
      (2:53, Roman Urdu, generic synthetic voice "Helio" —
      `avocado_v2:MAI_03`, rendered Dec 7, 2026). PLACEHOLDER — Carlo
      records his own voice on Dec 10 and replaces it. Never a clone
      of Carlo's voice, never submitted as the defence.
- [ ] Step 16: Neon — delete the step-15 branch (just-completed leaf),
      create step-16 from step-11; D1 — delete learn-mcp-step-06-auth
      (10/10 full, step-16-auth does not exist); Hyperdrive — delete the
      step-15 config first (10-config limit). Same delete-as-you-go
      pattern throughout.
