# Step 07 — Multi-Tenancy: Tenant Context, Shared + Dedicated Databases, Company Tools — NOTES.md

**Live `/mcp` URL:** https://learn-mcp-step-07.caruseibu.workers.dev/mcp
(deployed 2026-12-04 ~13:35 PKT, version
3810d443-4f7c-4e1c-a084-3eb1268c6ff2). Hyperdrive configs
`learn-mcp-step-07` id d0d33d05a4534b4d98fa4adad9732af1 (step-07
Neon branch, binding `HYPERDRIVE`) and
`learn-mcp-step-07-enterprise` id 33d78c0c543e4efc8b5dbd759e1bc770
(step-07-enterprise branch, binding `HYPERDRIVE_ENTERPRISE`),
both query caching OFF, both connecting as `stockroom_connector`.
D1 `learn-mcp-step-07-auth` (id f2c334a3-b7ef-4063-864d-c4f3bf7e6531),
KV `learn-mcp-step-07-settings` (id 46c461ccb5894bf180b4a6e09dde6ed1).
Local dev on `http://localhost:8794/mcp`.

**Update 2026-12-04 ~04:00 PKT (local build, build coordinator):**
full build in this folder — tenant module (`src/tenant.ts`,
`src/tenant-router.ts`), migrations 006 (tenants) + 007
(company_settings) with forced RLS, settings with KV read-through +
DELETE invalidation, 5 company tools (12 tools total), consent-page
company picker + `/accept-invite`, SSO wired with no provider linked
(deliberate, TENANCY.md §8). Independent read-only verifier: PASS
(typecheck exit 0; `npm test` 58 passed / 21 skipped — the 21 are
the real-DB blocks gated on Neon). Three verifier fixes landed and
re-verified (enterprise router raw-string env fallback, `resolveTier`
fails closed, TENANCY.md §3.4 corrected; session row checked against
token `sub`; migration 007 SQL CHECKs). Live local wrangler dev
:8794: full OAuth flow, JWT `sid` = D1 session id, `tools/list` =
12 tools, unauthenticated `/mcp` = 401, consent picker renders,
`/accept-invite` = 200. Cloudflare live already at that point: D1 +
KV created, fresh production `BETTER_AUTH_SECRET` uploaded.
First finisher attempt (04:14 PKT) blocked ONLY at step 1: `npm run
db:migrate` failed "read ECONNRESET" — the VM direct-database egress
approval card (requested 04:02 PKT) timed out unanswered (expired
04:12 PKT). Nothing was applied; the in-flight migration rolled
back cleanly.

**Update 2026-12-04 ~13:11 PKT (retry — migrate + real-Neon
verification):** Carlo approved the fresh DB permission card
promptly. `npm run db:migrate` on the step-07 branch applied
migrations 006 and 007 (000–005 already applied, inherited from the
step-06 branch). Verification (owner queries, throwaway scripts,
never in the repo): `schema_migrations` shows 000–007; RLS enabled +
forced on all 8 tables (customers, categories, products, orders,
order_items, tenants, company_settings, staging.flat_sales), 8
`tenant_isolation` policies, `stockroom_connector`
rolbypassrls=false, tenants 0 rows, company_settings 0 rows.
Counts differ from the pristine-seed expectations and are EXPLAINED,
not a defect: flat 84, unmigrated 1, customers 20, categories 12,
products 37, orders 109, order_items 109, global revenue gap
-979400.00 — the step-07 branch inherited step-06's live-test
residue (the demo seed copied into two test orgs during step-06's
live verification: 3 orgs × 28 flat rows, 4 orgs × 5 customers, one
extra order from the live `create_order` test, one extra
"Never-Ordered Test Widget" product). Per-org counts are still
exactly 28/5/3/9/27/27 with the 2500.00 quarantined-row gap, which
is what the tests assert.

**Update 2026-12-04 ~13:11–13:30 PKT (full suite on real Neon —
79/79):** `npm test` with `NEON_URL` + `NEON_TEST_URL` +
`NEON_ENTERPRISE_TEST_URL` + `NEON_CONNECTOR_URL` (connector
password set out of band, fresh random per run, never recorded):
**79 passed, 0 failed, 0 skipped** (5 files; typecheck exit 0).
The no-Neon run re-verified green as the documented baseline: 58
passed / 21 skipped. Six test-harness fixes were needed before the
real-DB blocks could actually run (all in the tests, plus one
product line — see TENANCY.md §9.5 for the full list):
(1) seed/migration import paths in `test/tenancy/isolation.test.ts`
(`../db/seed/...` → `../../db/seed/...`, same for all 8 migration
`?raw` imports — the wrong paths only surfaced once the real-DB
blocks ran); (2) the "fails cleanly without Neon" and demoted-admin
assertions made mode-conditional (without Neon they expect "Neon is
not configured", proving the check ran first); (3) `summaryTotal`
field name `total` → `total_spent` (the `groupBy=customer` query
reuses the best_customers revenue column; the old name made both
totals NaN); (4) 60s timeouts on the `create_order` test and
globally in `vitest.config.ts` (live Neon calls take ~1–4s each,
the 5s default timed out); (5) **product fix (one line):**
`src/settings.ts` `getCompanySettings` now PUTs the defaults into
KV when a company has no settings row (previously it returned
defaults without caching, so the settings-isolation test's final
assertion — Bob's KV key holding his defaults — failed with null);
the write path still DELETEs the key on update, so a cached default
can never mask a real change. First Neon run before the fixes: 70
passed / 3 failed / 6 skipped; after path/timeout/conditional
fixes: 71/3/5; after `total_spent` + timeout fixes: 78/1; after the
settings fix: **79/79**.

**Update 2026-12-04 ~13:32–13:35 PKT (Hyperdrive + deploy):**
connector password set out of band on both branches (fresh random
hex, generated in-process, never printed or recorded). Hyperdrive
configs created live (query caching OFF, verified with `wrangler
hyperdrive list`: both `disabled`, user `stockroom_connector`) and
added to `wrangler.jsonc` — shared as `HYPERDRIVE`
(d0d33d05a4534b4d98fa4adad9732af1), enterprise as
`HYPERDRIVE_ENTERPRISE` (33d78c0c543e4efc8b5dbd759e1bc770, the
binding name a `tenants.database_binding` stores). `wrangler
deploy` succeeded (version 3810d443-4f7c-4e1c-a084-3eb1268c6ff2)
with all bindings: SETTINGS KV, DB D1, HYPERDRIVE,
HYPERDRIVE_ENTERPRISE, `BETTER_AUTH_URL` vars binding. Wrangler
auth via `CLOUDFLARE_API_TOKEN` from the custom.cloudflare surrogate
(held only in the run's process env / a /tmp script, deleted after
use, never in a file or git).

**Update 2026-12-04 ~13:35–13:45 PKT (live `/mcp` verification,
deployed worker — ALL PASS):** discovery resource is the live
`/mcp`, authorization server the live `/api/auth`; unauthenticated
POST `/mcp` → 401. Full real OAuth flow with curl-equivalent
fetches against the live URL: sign-up created a test user + personal
company; test OAuth client `test-oauth-client` inserted directly
into the live D1 (`token_endpoint_auth_method='none'`,
`require_pkce=1`, redirect `http://localhost:8080/callback`) with
an `oauth_client_resource` link to the live `/mcp`; PKCE S256
authorize → consent (page renders the company picker) → token
exchange issued a real access token (`typ: at+jwt`, `alg: EdDSA`,
scope `openid profile email offline_access`, `aud` = [live `/mcp`,
live userinfo], `iss` = live `/api/auth`, `azp` =
`test-oauth-client`, `sid` present). With that token, through
Hyperdrive: `tools/list` returned exactly the 12 tools;
`list_my_companies` returned the personal company (admin, active);
`list_company_members` returned 1 admin; demo data copied into the
test org (customers 5, products 9, orders 27, items 27 — exact demo
counts); `list_orders` returned 20 orders on the first page;
`get_sales_summary` with `groupBy=month` returned 12 monthly rows,
total revenue 949900.00; `create_order` (2×, price frozen at write
time) created an order end to end and read back in `list_orders`;
`get_company_settings` returned the USD defaults, `update_company_settings`
(admin) returned EUR, and the read-back converged to EUR. Company
tools end to end through Hyperdrive: all green. **Dedicated-tier
routing, live:** a second test user + company was flipped to
`enterprise` / `HYPERDRIVE_ENTERPRISE` in the shared DB's
`tenants` table, a marker order was seeded only in the enterprise
DB, and the enterprise user's `list_orders` returned exactly that
marker order (1 order) while the shared user's `list_orders` never
saw it — the §10 "which database did this query reach" check,
answered with the marker-row method decided at build time.
Live-test residue (same pattern as step 06): the test users/orgs,
their demo data and the enterprise marker order remain in the
step-07 / step-07-enterprise branches.
Three live-test gotchas, for the next step: (1) sign-up / sign-in
POSTs need an `Origin` header or Better Auth answers 403;
(2) the authorize endpoint answers 200 with a JSON body carrying
the redirect URL (`{"redirect": true, "url": "/consent?..."}), not
an HTTP redirect; (3) the consent POST needs the consent page's own
query string as `oauth_query` — Better Auth appends signed params
(`exp`/`ba_iat`/...) to the authorize query when it redirects to
`/consent`, and the bare authorize query is rejected with a 400.
KV note: after `update_company_settings`, the read-back can still
show the stale cached default for a few seconds — Cloudflare KV is
eventually consistent (documented up to ~60s); a focused re-check
converged ~6s after the update, and the full run converged inside
its 90s retry window. The Neon row is the source of truth and is
correct immediately; the cache converges, it does not stick.
- **Claude / ChatGPT testing not done, no screenshots**
  (`claude.png` / `chatgpt.png`) — need live client sessions
  (parent browser tasks); the live URL and a working OAuth flow
  are ready for them, including the two-users-in-different-companies
  prompts from §10 (list orders; change settings as a member and
  as an admin; reconnect as a different company; ask for another
  company's order by ID).

## Reflection

- What I learned: multi-tenancy is a routing decision made once per request, not a property of the tools — the tenant module resolves company, role and tier from the verified token, and every tool just calls `forTenant`, which is why the same 7 step-06 tools gained isolation without knowing which database they use.
- What was hard and how I got past it: the real-Neon suite could not run at all until six small test-harness gaps were fixed — wrong import paths, a wrong field name, 5-second timeouts on live calls — each found by running the suite against real Neon and reading the failure, not by re-reading the code; the one product fix (caching the defaults) came from the same loop, when the settings-isolation test proved the cache assertion could not pass without it.
- What I will learn next on my own: semantic search in step 08 — how pgvector search stays tenant-scoped under the same row-level security, and how the retrieval question set measures whether it cites or abstains.
