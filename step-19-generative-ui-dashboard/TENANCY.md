# TENANCY.md — Step 07: Multi-Tenancy Decision Record

> Written in plan mode before any Step 07 code changed (step README prompt 2).
> Verified facts are marked **verified** with the date and the evidence;
> anything not yet run is marked **to verify**. No test result is claimed
> before `test/tenancy/` runs.

## 1. The three isolation models, compared

Sources: Neon multitenancy guide, book lessons 19.7 / 19.9 / 19.11 /
19.12, PostgreSQL row-security and schemas docs, and what Steps 04–06
actually built (Better Auth org plugin + D1 membership, Neon 3NF schema,
`forTenant()` + forced RLS, Hyperdrive with query caching off).

| | Pool — shared schema + RLS | Bridge — schema per tenant | Silo — database / Neon project per tenant |
|---|---|---|---|
| Isolation strength | Good, enforced by the database (FORCED policies on every business table); a missing `WHERE org_id` is still caught by RLS, and the static query check catches it in CI | Stronger namespace separation, but the same RLS discipline is still needed inside each schema — a schema boundary alone does not scope queries | Strongest: no shared rows at all; a wrong connection string is the only cross-tenant path |
| Cost | One database, one Hyperdrive config, one migration run | One database, but one schema per tenant; connection pooling gets complicated (one schema per transaction) | One database + one Hyperdrive config per enterprise tenant; cost and ops scale with tenants |
| Migrations | Run once, on the shared branch | Run once per schema (N × work), and a failed schema leaves tenants on different versions | Run once per database (shared + each dedicated DB); the `db:migrate:all` script does this |
| Noisy neighbours | Shared compute; a heavy tenant slows everyone (mitigated by per-company limits in Step 20) | Shared compute too — schemas do not isolate CPU | A dedicated database isolates compute for the tenant that pays for it |
| Backups / restore | One backup covers all tenants; restoring one tenant means restoring its rows, not the database | Per-schema restore is possible but fiddly | Per-tenant backup and restore is natural |
| Compliance (residency, deletion, audit) | Deletion is row deletion; residency is the shared database's region | Same as pool, plus schema-level audit | A tenant's data can live in its own region and be dropped as a whole database |

### Decision (verified against what Step 06 built)

- **Shared schema + forced RLS for most companies (the "shared" tier).**
  This is what Step 06 already proved: `forTenant()` sets
  `app.tenant_id` per transaction, RLS is ENABLED + FORCED on all five
  business tables + `staging.flat_sales`, the connector role is
  `NOBYPASSRLS`, and the data-matrix test + static query check pass
  (59/59 on real Neon, Step 06).
- **A dedicated Neon database for an "enterprise" tier**, behind the
  tenant router (§3), with the same numbered migrations applied to it.
  One Hyperdrive config per database, query caching OFF.
- **Rejected: schema per tenant.** It multiplies migration work by the
  number of schemas, complicates pooling (one schema per transaction,
  book 19.9), and buys little over RLS at Stockroom's scale.
- **Rejected: dedicated database for everyone.** Strong isolation, but
  migrations × databases and cost × databases, for customers who do
  not need it.
- **Rejected: a separate deployment per customer.** Simple isolation,
  but every update ships N times.

## 2. Tenant context — verified mechanism

### 2.1 What is resolved, once per request

```ts
export interface TenantContext {
  orgId: string;   // company, from the verified token binding (§2.2)
  userId: string;  // from token `sub`
  role: string;    // raw `member.role` from D1, fresh per request
                   // ("admin" / "member" / "owner"; may be comma-separated)
  tier: TenantTier; // from the `tenants` table (§3); default "shared"
}
export type TenantTier = "shared" | "enterprise";
```

`createServer(caller)` keeps receiving one caller object; the tenant
context rides inside it. Every tool, resource and prompt handler receives
it from the closure — no handler re-derives the org, and no handler
imports the auth or DB layers to look it up itself.

### 2.2 How the active company is determined — VERIFIED 2026-12-04

Verified live against the Step 07 worker on localhost:8794 (real OAuth
flow with curl: sign-up → PKCE authorize → consent → token exchange).
The real access token is a JWT (`typ: at+jwt`, `alg: EdDSA`) whose
payload carries, among others:

- `sub` — the user id
- `sid` — the Better Auth **session id** (verified: the `sid` in the
  token equals the session row's `id` in D1)
- `jti`, `aud` (the `/mcp` resource + userinfo), `client_id`, `azp`,
  `scope`, `iss`, `iat`, `exp` (3600s)

The `/mcp` gate (`requireMcpAuth` → tenant resolution) therefore:

1. Verifies the bearer token exactly as Step 04 does (signature against
   JWKS, issuer, audience = the `/mcp` resource, expiry, `azp`
   required).
2. Takes `userId` from `sub` and `sessionId` from `sid` — both from the
   verified token, never from tool input, never from a claim the client
   could edit.
3. Reads the session row by `sid` from D1 and takes its
   `activeOrganizationId` — the company the user picked when they
   connected (set via the org plugin's `setActiveOrganization`, §2.3).
   The token carries no role and no org in its payload; the company
   comes from the session record the server itself issued, looked up
   server-side.
4. If the session has no active company yet (verified: a fresh sign-up
   leaves `activeOrganizationId` NULL even though the sign-up hook
   created the personal company), falls back to the user's first
   (oldest) membership — the Step 04 behaviour — **and pins it** by
   writing it into the session's `activeOrganizationId`, so the token
   speaks for that company for its whole life. A user with one company
   never notices; a user with several picks explicitly (§2.3).
5. Re-reads membership + role from the D1 `member` table for **that
   (userId, orgId) pair** on every request. No membership row → 401.
   Role comes from that row (`member` / `admin`; `owner` counts as
   admin via the existing `isAdminRole()` helper).
6. Reads the tier from the `tenants` table (§3) for that `orgId`.

**Why the re-check matters:** a removed person's token keeps working
until it runs out (up to 1 hour here — our tokens live 3600s). Without
the per-request re-check the exposure window would be an hour. The
re-check closes it: a removed member or a demoted admin loses access
on the **next call**.

### 2.3 The company picker

The user picks the company **when they connect**. The `/consent` page
(the step's own page, served at `GET /consent`) lists the user's
companies (from the org plugin's `GET /organization/list`, session
cookie) and posts the choice to `POST /organization/set-active` before
recording consent. The chosen company is then the session's active
company, and every token minted from that session speaks for it. There
is still no switch-company tool — switching means reconnecting with a
different active company. `list_my_companies` tells the user how.

### 2.4 What this fixes over Step 04

Step 04's `resolveCaller()` always used the user's **first**
membership, so a user in several companies always acted as their first
one (Step 04 NOTES.md, Honest limitations). Step 07 closes that gap:
the session's active company is the company, and the token is bound to
it for its life.

## 3. Shared-vs-dedicated DB router

### 3.1 The `tenants` table (migration 006)

Lives in **Neon** (business data):

```sql
CREATE TABLE IF NOT EXISTS tenants (
  org_id           TEXT PRIMARY KEY,
  tier             TEXT NOT NULL DEFAULT 'shared'
                   CHECK (tier IN ('shared', 'enterprise')),
  database_binding TEXT,          -- Hyperdrive binding name, enterprise only
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

- **One row per org.** A new org gets its row when the org is created
  in Neon terms — the router creates it lazily on first tier lookup
  (`INSERT ... ON CONFLICT DO NOTHING`, tier `'shared'`), inside the
  same transaction, so an explicit row always exists and tier changes
  are auditable. Default-to-shared when no row exists is the fallback,
  never the primary path.
- **Source of truth for routing is the shared DB.** The same migrations
  run on every tenant database, so a dedicated DB also contains a
  `tenants` table, but the router reads tier from the **shared**
  database only; a dedicated DB's copy exists for schema consistency,
  not for routing decisions.
- **Tier lives in Neon, membership lives in D1.** Resolving a tenant
  costs two lookups per request (D1 membership + Neon tier). The tier
  read is a single indexed PK lookup, done fresh per request, and is
  **not** cached in KV: tier changes are rare but security-relevant —
  a stale cached tier could route an enterprise org's queries to the
  shared DB (a leak) or a shared org's to a DB it does not own (an
  outage). Freshness wins over one lookup.
- RLS applies to `tenants` like every business table (ENABLE + FORCE,
  `tenant_isolation` policy on `org_id = current_setting(...)`). The
  tier lookup runs inside `forTenant` with the tenant set, so the
  policy passes for the org's own row.

### 3.2 The router

`src/tenant-router.ts` — one function the tools use. It generalises
Step 06's `forTenant(env, orgId, fn)`:

```ts
export async function forTenant<T>(
  env: Env, ctx: TenantContext, fn: (client: TenantQuery) => Promise<T>
): Promise<T>;
```

Behaviour:
- `tier === "shared"`: client from the **shared Hyperdrive config**;
  inside one transaction, set the tenant for that transaction only
  with `set_config('app.tenant_id', ctx.orgId, true)` (Step 06's
  helper), so a pooled connection never leaks the previous caller's
  company (book 19.9).
- `tier === "enterprise"`: client from **that org's own Hyperdrive
  config** (binding name from `tenants.database_binding`); the same
  `set_config` call runs inside the transaction as belt-and-braces —
  the dedicated DB holds only that org's rows, and its RLS policies
  (same migrations) still apply.
- **Tools never know the tier.** They call `forTenant(ctx, fn)` and get
  a client; the router decides. No tool branches on `tier`, no tool
  names a binding.
- **Architecture boundary (Step 17):** only the tenant module opens a
  transaction or sets the tenant; tools never import the database
  driver (`pg`) or a Hyperdrive binding.

### 3.3 Hyperdrive per DB

One Hyperdrive config per database, query caching **OFF** (Step 06
rule): the shared `step-07` branch config, plus one config per
dedicated enterprise database. Each config is declared in
`wrangler.jsonc` under a distinct binding name; the binding name is
what `tenants.database_binding` stores. The Worker reaches Neon **only**
through Hyperdrive and holds no connection string; only the migration
scripts use the owner's connection string, from a git-ignored file.

### 3.4 Migrations across every tenant database

- Same numbered migrations applied to the shared branch **and** each
  dedicated DB. New npm script `db:migrate:all` — runs the migration
  runner (`scripts/migrate.mjs`) once per database: shared branch
  first, then each dedicated DB listed in `NEON_ENTERPRISE_URLS`
  (environment / git-ignored file). The `tenants` table stores only the
  Hyperdrive *binding name* per enterprise org, never a connection
  string, so the runner cannot list enterprise databases from it —
  the operator supplies the URLs, in the same order the bindings were
  provisioned. Connection strings come from a git-ignored file /
  environment only, never from committed config.
- Down-migrations stay dev-only, applied by hand in reverse order
  (Step 05 rule).
- **Provisioning note:** a dedicated enterprise DB is a new Neon
  branch. Against the free tier's 10 branches per project, each
  enterprise tenant consumes branch budget; the builder counts branches
  before creating one and records the count in NOTES.md. No branch/DB
  is created in this design record.

## 4. Company settings — Neon + KV cache

### 4.1 Storage (migration 007)

```sql
CREATE TABLE IF NOT EXISTS company_settings (
  org_id            TEXT PRIMARY KEY,
  currency          TEXT NOT NULL DEFAULT 'USD',  -- validate: ISO 4217 code
  fiscal_year_start TEXT NOT NULL DEFAULT '01-01', -- validate: MM-DD
  sales_threshold   NUMERIC NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Fields are exactly the README's three: **currency, fiscal year
start, sales threshold**. No extra settings are invented. RLS applies
like every business table. The settings row lives in the **shared**
database even for enterprise companies — the dedicated database holds
business rows; the shared database holds the routing and
configuration truth (`tenants`, `company_settings`).

### 4.2 KV cache — `org:<orgId>:settings`

- Cache key built with the tenant helper (§6):
  `tenantKey(ctx, "settings")` → `org:<orgId>:settings`.
- **Read path (read-through):** `get_company_settings` checks KV
  first; on miss, reads Neon (inside `forTenant`, RLS-enforced) and
  populates KV. Any member of the org may read.
- **Write path (admin only):** `update_company_settings` validates
  with Zod, writes Neon first, then **deletes the KV key**
  (invalidation, not a write-through update) so the next read
  re-populates from the source of truth. If the KV delete fails, the
  write is still reported as succeeded, but the tool result text says
  so ("settings saved; cache invalidation failed, cached values may
  be up to <TTL> stale") — never silently pretending the cache is
  fresh.
- **Staleness budget:** KV is read-mostly data that may be up to a
  minute stale (AGENTS.md store guide). For settings that is
  acceptable **only** because invalidation makes the normal path
  fresh; the residual risk is a failed invalidation or a concurrent
  read racing the delete. TTL recorded in NOTES.md at build time.
- **Settings are per-company, never per-user.** The key contains the
  org only.

### 4.3 How settings are used (later steps)

`sales_threshold` is the natural trigger for Step 15's
`sales.threshold_reached` event and Step 20's per-company limits;
`currency` and `fiscal_year_start` feed Step 05/06's sales answers
and Step 13's reports. Step 07 only stores and serves them — it does
not rewire the sales tools to consume them.

## 5. The five company tools

All Zod 4 schemas wrapped in `z.object(...)`, structured output +
short text summary, annotations set correctly (Step 05 pattern).
**No tool accepts `org_id` or `user_id` as input — ever**, except the
documented `remove_member` case below.

| Tool | Input | Who | Behaviour |
|---|---|---|---|
| `list_my_companies` | `{}` | any member | Returns the orgs the caller belongs to (id, name, role, whether it is the active one for this token) plus the instruction to **reconnect** to work in another company. It does **not** change the company a token speaks for. `readOnlyHint: true`. |
| `get_company_settings` | `{}` | any member | Read-through KV cache (§4.2); returns currency, fiscal year start, sales threshold for the caller's org. `readOnlyHint: true`. |
| `update_company_settings` | `{ currency?, fiscal_year_start?, sales_threshold? }` — all optional, at least one present; Zod-validated ranges/formats | **admin only** | Writes Neon, invalidates `org:<orgId>:settings`. A member gets a clear 403-style `isError` (Step 04 `list_company_members` pattern: reveal nothing beyond their own role). Not `readOnlyHint`; not destructive. |
| `invite_member` | `{ email, role? }` — email must be a valid email; role defaults to `member`. An invitee is never invited as `admin` through this tool. | **admin only** | Writes the org plugin `invitation` row for the caller's org only, through the database adapter (§5.1). |
| `remove_member` | `{ userId }` — a *member* id within the caller's own org, not an org id. The "no user id as input" rule is about *choosing whose data to touch* — here the caller names a member of their own company to remove, and the tool verifies that user is a member of the caller's org before acting. | **admin only** | Deletes the `member` row in D1. The removed person loses access on their **next call** (§2.2 re-check). Admins cannot remove themselves, and removing the last admin is also refused. `destructiveHint: true`. |

### 5.1 Why invite/remove go through the database adapter

- The organization plugin's own endpoints expect a **signed-in
  browser session**, not the connector's OAuth token. The MCP tools
  therefore cannot call those endpoints.
- The tools write the same rows the plugin's endpoints write
  (`invitation` / `member` in D1), using Drizzle over the same D1
  binding, **inside the tenant context**, checking the caller's admin
  role themselves first. The invitee accepts on a **signed-in page**
  of the server (`/accept-invite`).
- **The server sends no email.** An invitation is accepted only for a
  signed-in user whose **verified email matches** the invitation.
  This limit is written here, not hidden.
- **Removal is immediate in effect, not in token lifetime:** deleting
  the `member` row does not revoke the already-issued access token
  (1-hour lifetime), but the per-request membership re-check (§2.2)
  means the next call fails. That is the designed behaviour; token
  revocation is not claimed.

### 5.2 Errors

- Member calling an admin tool → `isError` result, 403-style text
  naming their role and the org, revealing nothing else (Step 04
  pattern).
- Unknown org / no membership → 401 at the gate, before any tool runs.
- Invite of an already-member email, remove of a non-member, remove
  of the last admin → recoverable `isError` with a plain-language
  reason, no stack trace, no D1/Neon internals.

## 6. Tenant-scoped helpers (reused by every later step)

```ts
export function tenantKey(ctx: TenantContext, ...parts: string[]): string;
// tenantKey(ctx, "settings")            -> "org:<orgId>:settings"
// tenantKey(ctx, "user", userId, "note", noteId)
//   -> "org:<orgId>:user:<userId>:note:<noteId>"

export function tenantObjectName(ctx: TenantContext): string;
// -> "org:<orgId>:user:<userId>"  (Durable Object names, Step 11)
// Company-wide state (Step 20 quotas): "org:<orgId>" — separate helper
// or an explicit flag; decided at Step 11/20 build time, not here.

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string; // idempotency / tracing correlation
}
// Carried in every queue message (Step 12), Workflow param (Step 13),
// task (Step 14) and event (Step 15). The handler RE-CHECKS membership
// + role from the database before each consequential action (write,
// send, payment, approval) — never trusting the role captured when the
// work began. If the right is gone, it stops, records a clear reason,
// and does nothing.
```

- **Key hygiene:** parts are joined with `:`; no part may itself
  contain `:` or come from tool input (parts are server-derived:
  fixed strings and the verified `orgId`/`userId`). A part from
  untrusted input would let a caller forge another tenant's key —
  the unit tests (§9) include a key-collision attempt.
- **Logs:** log fields start with the company (`org:<orgId>`), so a
  log line is attributable; logs never contain tokens, connection
  strings, or another tenant's data.

## 7. A company's life — create, invite, switch, remove, close

- **Create:** first sign-in creates a personal company (Step 04 hook
  + lazy fallback); Step 07 adds the `tenants` row (§3.1) to the same
  path (lazy creation on first tier lookup).
- **Invite / remove:** §5.1. Removal takes effect on the next call.
- **Switch:** reconnect with a different active company (§2.2–2.3).
  No tool switches. `list_my_companies` tells the user how.
- **Close:** an admin-only action that (a) removes members / blocks
  new sign-ins, (b) leaves rows in place for audit, and (c) is **not**
  a hard delete of Neon rows or the D1 org in Step 07 — hard deletion
  and its compliance consequences (backups, dedicated-DB teardown)
  are out of scope for this step and recorded here rather than
  half-built. If the org plugin offers a safe close/delete, use it
  and document it; do not invent one.

## 8. Org + SSO plugin notes

- **What:** Better Auth **SSO plugin** (`@better-auth/sso`, OIDC and
  SAML), linking **one company's OIDC identity provider to its
  organization**, so staff who sign in through it land in that
  company with the **member** role.
- **How it differs from Step 04:** Step 04 has **no SSO at all** —
  its optional prompt 9 was not implemented, and email + password is
  the only sign-in method. Step 07's SSO is **per-organization**,
  not global: the IdP is linked to a specific org, not to the server.
  It is also **optional** in the Step 07 README ("Optional:
  per-company single sign-on") — build order is core tenancy first,
  SSO last, and it may be deferred without blocking the step's
  submission if the core suite passes.
- **Two companies:** if a user belongs to two orgs, each org's IdP
  lands them in that org (the org is chosen by which IdP they signed
  in through / which company they picked at connect). If one IdP were
  linked to two orgs, the landing org would be ambiguous — the design
  requires an explicit org pick in that case and refuses to guess;
  record the actual plugin behaviour at build time rather than
  assuming it.
- **What Step 07 needs before building SSO:** a test OIDC provider.
  No real enterprise IdP is available in this project; the honest
  route is a stub/mock OIDC provider for tests plus a written
  procedure for linking a real one, with the mock clearly labelled.
  Do not claim a live enterprise SSO test that did not happen.
- **Build decision (2026-12-04, after the core suite passed):**
  the plugin is **wired, no provider is linked**. `@better-auth/sso`
  1.7.29 is installed, `sso()` is in the plugin list in both
  `src/auth.ts` and `auth.config.ts`, and the `sso_provider` table
  exists in D1 (migration `migrations/0001_graceful_hellfire_club.sql`,
  applied local + remote). No provider row was created, deliberately:
  a mock IdP would need a real OIDC issuer, and the only stub
  available inside this step would be an unreachable issuer URL —
  which proves only the failure path — or a stub issuer running on
  this same Worker that mints tokens for anyone, which would be a
  backdoor on the deployed server. Neither is shipped. Linking a
  real provider is a deployment-time step: an admin creates the
  `ssoProvider` row (via the plugin's SSO admin endpoints) with the
  provider's `issuer`, `domain`, `organizationId` and OIDC client
  credentials; staff who then sign in through that IdP land in the
  linked company with the member role. No live enterprise SSO test
  is claimed.
- **What SSO does not change:** the tenant module still resolves
  `{orgId, userId, role, tier}` from the token and re-checks
  membership every request. SSO changes *how the user authenticates*,
  not how the server authorises. A user who authenticates via SSO but
  is then removed from the org still loses access on the next call.

## 9. Test plan — `test/tenancy/` (inside the existing `test/` folder)

Runs under the copied Vitest config with `npm test`.

### 9.1 Fixtures

- **Company A — shared tier**, with an admin user, a member user, and
  a user who will be removed mid-suite.
- **Company B — dedicated tier**, with an admin user and a member user.
- **A user in both companies**, to exercise the connect-time company
  pick and `list_my_companies`.
- Seed orders in both companies (Step 05 seed pattern, copied per org)
  so guessed-ID tests have real targets to miss.

### 9.2 Cases (every attempt must FAIL — a pass is a leak)

1. **Guessed order IDs:** A acts as A and requests B's order by id.
   Must fail / return empty.
2. **Resource URIs:** A requests B's `note://` / order resource URI.
   Must fail.
3. **KV keys:** A attempts to read B's keys (`org:<B>:settings`,
   `org:<B>:user:<…>:note:<…>`) through any tool path. Must fail.
4. **WHERE clause removed:** a query with its `WHERE org_id = …`
   removed. RLS must still block it — the Step 06 guarantee
   re-proven here, on both tiers.
5. **Switching to a company you don't belong to:** A presents a
   token/session bound to B (or asks to act as B). Must fail at the
   gate (401), not inside a tool.
6. **Access after removal:** remove A's member mid-suite; their next
   call with the pre-removal token must fail.
7. **Demoted admin:** demote A's admin to member mid-suite; their
   next call to `update_company_settings` / `invite_member` /
   `remove_member` must fail with the 403-style error.
8. **Tool argument naming another company:** pass `org_id` (or any
   company/user id field) to a tool. Must be rejected by the schema
   (no such field) or ignored — and the test asserts the caller's own
   data is what comes back, not the named company's.
9. **Settings isolation:** A updates A's settings; B's
   `get_company_settings` is unchanged and B's KV key is untouched.
10. **Dedicated-tier routing:** B's queries reach B's database, A's
    reach the shared database. Confirmed by data separation in tests
    plus the deployment check (§10).

### 9.3 Unit tests (alongside the suite)

- `tenantKey()` / `tenantObjectName()` — exact strings, no collisions
  between orgs, no `:` injection from parts.
- `TenantEnvelope` — round-trips through JSON; missing/altered
  `orgId` is detected by the handler re-check (tested in Steps 12–15,
  designed here).
- Tenant resolution — removed member, demoted admin, unknown org,
  token with no company binding.

### 9.4 What the suite needs (gated)

- A real shared Neon branch (`step-07`) **and** a real dedicated
  Neon test database, both migrated.
- Test users/orgs in D1 (local D1 in the Vitest plugin is fine for
  auth; Neon needs real branches — the suite cannot run against a
  mocked Postgres and still prove RLS).
- The `tenants` table populated for both fixture orgs.

### 9.5 Test results — 2026-12-04 (local run, no Neon yet)

`npm run typecheck`: exit 0. `npm test`: **58 passed, 21 skipped**
(5 files, 79 total). The skipped 21 are the real-database blocks, gated on
`NEON_TEST_URL` / `NEON_ENTERPRISE_TEST_URL` — they have not run yet
and nothing about them is claimed here.

What ran and passed (local D1, no Neon):
- Tenant helpers: `tenantKey` exact strings, no cross-org collisions,
  `:` in a part throws; `tenantObjectName` exact strings;
  `TenantEnvelope` JSON round-trip.
- `list_my_companies` for a user in two companies, with the session
  pin (`sid`) marking the picked company active — not the first
  membership.
- Admin guards (no Neon call): a member's `invite_member`,
  `remove_member` and `update_company_settings` all fail with the
  403-style "only company admins can" error.
- `get_company_settings` without Neon fails cleanly with "Neon is not
  configured" and no connection string in the message.
- Gate (case 5): a token bound (via `sid`) to a company the user does
  not belong to gets 401 at the gate, before any tool runs.
- Removal (case 6): a member removed through `remove_member` gets 401
  on their next call with the pre-removal token.
- Demotion (case 7): an admin demoted to member in D1 loses
  `update_company_settings` and `invite_member` on the next call.
- Empty settings patch is rejected by the schema ("at least one
  setting").
- No resource surface (case 2): `resources/list` answers -32601
  Method not found.
- Enterprise binding resolution (3 new unit tests, after the
  independent verification below): a Hyperdrive binding object is
  used; a raw connection-string env var is accepted as a fallback
  (the case-10 test path); an unbound binding fails cleanly.

Independent verification (read-only verifier subagent, 2026-12-04):
typecheck exit 0, suite 55/21 at the time, no secrets in tracked
content, settings fields / cache invalidation / invite member-only /
tenant resolution / migrations 006–007 / SSO wiring all PASS. It
found one blocker and two should-fixes, all fixed in this session
(and re-verified by the 58/21 run above):
1. **Blocker — case 10 could not pass as written:**
   `resolveTenantConnectionString` read the enterprise binding only
   as a Hyperdrive object, but the case-10 test sets
   `database_binding = 'NEON_ENTERPRISE_TEST_URL'`, forwarded as a
   plain string env var — the lookup returned `undefined` and the
   router threw "not bound". Fixed: the router now accepts a raw
   string env value as a fallback (tests / local only — the deployed
   Worker always binds Hyperdrive objects, so it never holds a
   connection string). Covered by the 3 new unit tests above.
2. **Should-fix — `resolveTier` silently fell back to shared on any
   error.** An enterprise org's queries would have landed in the
   shared DB on a transient failure. Fixed: it now fails closed —
   only the "tenants table does not exist yet" (migration 006 not
   applied) case still defaults to shared; any other lookup failure
   is rethrown and the gate fails the call.
3. **Should-fix — `db:migrate:all` vs §3.4.** The doc said enterprise
   DBs are "listed from the `tenants` table"; the script takes them
   from `NEON_ENTERPRISE_URLS` (the table stores binding names, never
   connection strings, so the runner cannot list them from it). §3.4
   corrected to match the script.
Also fixed from the verifier's notes: stale `resolveCaller`
comment in `test/auth.test.ts` (the `src/auth.ts` one already said
`resolveTenant`); session row now checked against token `sub`
(defense in depth — a `sid` naming another user's session speaks
for no company); §5 table now matches the code (no self-removal at
all, and removing the last admin refused); migration 007 gained SQL
`CHECK`s on the currency and fiscal-year-start formats (Zod is not
the only guard now); package description corrected to
multi-tenancy; §2.1 role type corrected to the raw `member.role`
string; the settings-isolation test now asserts the KV state
directly (Alice's key is `null` after her update, re-populated on
her read; Bob's key still holds his defaults).

What still needs the real databases (parent gates): the shared
`step-07` Neon branch (+ `NEON_URL`) for cases 1, 3, 4, 8, 9 and the
tenants-row check; a dedicated enterprise test database (+
`NEON_ENTERPRISE_TEST_URL`) for case 10. The suite migrates the
enterprise database itself in-test; the shared test database is
migrated by the runner (`npm run db:migrate`, 000–007).

Live local checks (wrangler dev :8794, 2026-12-04, no Neon): full
curl OAuth flow (sign-up → authorize → consent → token exchange)
returns a 701-char access token whose JWT carries `sid` equal to the
D1 session row id (verified directly against the dev server's D1
file); `tools/list` returns all 12 tools; `list_my_companies`
returns the personal company (admin, active); `get_company_settings`
fails cleanly without Neon; unauthenticated `/mcp` is 401; the
consent page renders the company picker; `/accept-invite` is HTTP 200.

### 9.6 Real-Neon results — 2026-12-04 (finisher retry)

DB permission approved by Carlo ~13:10 PKT; `npm run db:migrate`
applied 006 + 007 to the `step-07` branch (000–005 inherited from
step-06). RLS enabled + forced on all 8 tables, 8
`tenant_isolation` policies, connector role NOBYPASSRLS. Counts are
multiples of the pristine seed (flat 84, customers 20, orders 109,
gap -979400.00) because the branch inherited step-06's live-test
residue — per-org counts are still exactly 28/5/3/9/27/27 with the
2500.00 quarantined-row gap.

`npm test` on real Neon: **79 passed, 0 failed, 0 skipped** (5
files; typecheck exit 0), with `NEON_URL` + `NEON_TEST_URL` +
`NEON_ENTERPRISE_TEST_URL` + `NEON_CONNECTOR_URL`. The no-Neon run
re-verified green as the baseline: 58 passed / 21 skipped.
Six test-harness fixes landed on the way to 79/79 (all in the
tests, plus one product line):
1. Seed/migration import paths in `test/tenancy/isolation.test.ts`
   (`../db/seed/...` → `../../db/seed/...`, same for all 8
   migration `?raw` imports — the wrong paths only surfaced once
   the real-DB blocks actually ran).
2. The "fails cleanly without Neon" test and the demoted-admin
   first assertion made mode-conditional: without Neon they expect
   "Neon is not configured" (proving the check ran first); with
   Neon they expect success.
3. `summaryTotal` field name `total` → `total_spent` (the
   `groupBy=customer` query reuses the best_customers revenue
   column; the old name made both totals NaN).
4. 60s timeouts on the `create_order` test and globally in
   `vitest.config.ts` (live Neon calls take ~1–4s each).
5. **Product fix (one line):** `src/settings.ts`
   `getCompanySettings` now PUTs the defaults into KV when a
   company has no settings row (previously it returned defaults
   without caching, so the settings-isolation test's final
   assertion — Bob's KV key holding his defaults — failed with
   null). The write path still DELETEs the key on update.
Runs on the way: 70 passed / 3 failed / 6 skipped (before fixes),
71/3/5, 78/1, then 79/79.

Live verification against the deployed Worker (2026-12-04
~13:35–13:45 PKT, full record in NOTES.md): discovery, 401, full
OAuth flow, EdDSA at+jwt token, `tools/list` = exactly 12,
company tools end to end through Hyperdrive (demo seed 5/9/27/27,
`list_orders` 20 on first page, sales summary 12 monthly rows
total 949900.00, `create_order` end to end + read-back, settings
USD → EUR → read-back EUR). **Dedicated-tier routing, live:** a
second user/company flipped to `enterprise` /
`HYPERDRIVE_ENTERPRISE` reads a marker order seeded only in the
enterprise DB, and the shared user never sees it — the §10
"which database" check, answered with the marker-row method.
KV note: after a settings update the read-back can still show the
stale cached default for a few seconds (Cloudflare KV is
eventually consistent, documented up to ~60s); a focused re-check
converged ~6s after the update. The Neon row is the source of
truth and is correct immediately.

## 10. Deploy + live test plan (to run after build, not now)

- Deploy as Worker `learn-mcp-step-07` with its own D1
  (`learn-mcp-step-07-auth`), own KV namespace, own Hyperdrive
  configs, fresh `BETTER_AUTH_SECRET`, `compatibility_date` = the
  creation date in UTC.
- Live prompts in Claude and ChatGPT as **two users in different
  companies**: list orders; change settings as a member (refused) and
  as an admin; reconnect as a different company; ask for another
  company's order by ID (refused). Include a user in two companies
  who picks each in turn on the **deployed** server — "a company
  picker that works locally can loop once deployed".
- Confirm which database each company's queries reached (method: the
  dedicated DB holds a marker row / the shared DB's query log — TBD
  at build time).
- Screenshots `claude.png` / `chatgpt.png` showing two users in
  different companies each seeing only their own data, and a
  cross-company request being refused, in **both** clients.
- `NOTES.md` starts with the live `/mcp` URL and ends with the
  three-line reflection; tag `step-07-done`; submit via the form once
  (STOP point unchanged — never a PR to `panaversity/learn-mcp`).

## 11. What Step 07 verified from Step 06 before starting code

Step 06 landed 2026-12-04 ~03:20 PKT: live-verified, committed
47befa7, tagged `step-06-done`, pushed to fork branch `staging/main`
(e51b8dc). Live URL: https://learn-mcp-step-06.caruseibu.workers.dev/mcp.

1. `forTenant(env, orgId, fn)` — per-transaction `set_config`, exact
   signature in `src/neon.ts`; tools never import `pg`.
2. RLS **FORCED** policies on every business table + connector role
   without `BYPASSRLS` — proven by Step 06's data-matrix test and
   query check, 59/59 on real Neon.
3. Shared Hyperdrive config (query caching OFF) working from the
   deployed Worker — Step 05's direct `pg` + `NEON_URL` path is
   replaced for the deployed server.
4. Neon branch `step-06` with Step 06's migrations 000–005 applied;
   Step 07 continues the numbering at 006.
5. `list_orders`, `get_sales_summary`, `create_order` working live,
   as the regression surface the router and the tenancy suite
   exercise.
6. Step 06 committed and tagged — the uncommitted pile does not grow
   across two steps.

## 12. Decisions deliberately deferred to build time

- Dedicated-DB provisioning: new Neon branch vs new project, and the
  branch-budget count (§3.4).
- The observable "which database did this query reach" check (§9.2) —
  decided at build time: the enterprise test database holds a marker
  customer ("Enterprise Marker Co") that exists nowhere in the shared
  database; the test asserts the enterprise company's tools see the
  marker and the shared company's tools do not (case 10).
- Company-close semantics (§7).
- KV TTL for the settings cache (§4.2) — decided: no TTL is set; the
  cache is invalidated (deleted) on every settings write, and the
  read-through re-populates on the next read. A failed invalidation
  is reported in the tool result, never hidden.
- Whether inviting as `admin` is possible / allowed (§5) — decided:
  no, this tool only invites as `member`.
- SSO build vs defer (§8) — decided after the core suite passed:
  plugin wired, no provider linked (see §8 for the reasoning).
- `resolveCaller` vs `resolveTenant`: the Step 04 D1 lookup moved
  into the tenant module as `resolveTenant` (DESIGN.md §2.1 said it
  "stays" — the lookup itself is unchanged, but it now also needs the
  session id from the token and the tier from the router, so it lives
  in `src/tenant.ts`; the old export is gone, not wrapped).
- Enterprise binding resolution (decided after independent
  verification, 2026-12-04): the router prefers a Hyperdrive binding
  object; a raw connection-string env var under the same name is
  accepted as a fallback, for tests / local runs only. The deployed
  Worker always binds Hyperdrive objects and never holds a connection
  string.
- `resolveTier` failure mode (decided after independent verification,
  2026-12-04): fail closed. Only the "tenants table does not exist
  yet" (migration 006 not applied) case defaults to shared; any other
  lookup failure is rethrown and the gate fails the call, instead of
  silently routing an enterprise org's queries to the shared DB.
- Session-row check (decided 2026-12-04): `resolveTenant` verifies
  the session row's `userId` matches the token `sub` — a `sid`
  naming another user's session speaks for no company.
- Settings defaults are cached (decided 2026-12-04, finisher): `getCompanySettings` PUTs the defaults into KV when a company has no settings row, so a later read does not hit Neon again; the write path still DELETEs the key on update. Live note: KV is eventually consistent, so a read-back just after an update can show the stale default for a few seconds (converged ~6s in a focused re-check) — the Neon row is the source of truth and is correct immediately.
- "Which database did this query reach" (decided 2026-12-04, finisher): answered live with the marker-row method — an order seeded only in the enterprise DB is visible to the enterprise company's tools and invisible to the shared company's tools.

The items above marked "decided" were resolved at build time and are
recorded here; the rest remain build-time verifications, recorded in
NOTES.md when resolved.
