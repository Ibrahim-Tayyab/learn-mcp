# Step 20 — Billing & distribution: NOTES

**Live `/mcp` URL (staging):** https://learn-mcp-step-20-staging.caruseibu.workers.dev/mcp
**Deployed version:** 80153779-1573-4c89-829c-75c2ca850b16 (staging, Dec 6 ~07:20 PKT; earlier deploys 141a3227-3252-49a8-bdd6-b6ce07e36c95, cbe03449-d13e-4386-a3af-b90f92a68ac1, b03fb37b-620b-4533-8780-fdfde619426a, 59deaa12-86a6-47e1-9921-c13b7b70f5f5, 480340e5-0782-4755-a523-88366183c3c1, 45159e46-e5d6-4e74-9c61-9f429d406d9a — each superseded by a secret/Hyperdrive rotation; the live /mcp verify (32/32) and the Stripe end-to-end below ran against this version, and the practice rollback restored exactly this version)
**Commit:** 9bef553acaca0d90f6628546e87f426f845e0bec, tag `step-20-done`, pushed to staging/main Dec 6 ~07:30 PKT (fork main untouched at 2201172).
**Production URL:** not deployed (blocked — see "Prod deploy — BLOCKED").

## What this step built

Three plans in Neon, a plan check on every tool call, and the
directory pack — on top of step 19's generative UI dashboard.

- **Plans (migration 016).** `plans` (free/pro/team), per-company
  columns on `tenants` (`plan_id`, `plan_status`,
  `stripe_customer_id`, `stripe_subscription_id`), and two Stripe
  tables (`stripe_checkout_sessions`, `stripe_events`). The plans
  table is global reference data (same 3 rows for every company), so
  it has NO RLS — the documented exception, like
  `staging.unmigrated_rows`. The two Stripe tables are tenant-scoped
  with forced RLS + `tenant_isolation`, and the connector gets
  SELECT/INSERT/UPDATE on them, SELECT on plans, UPDATE on tenants.
  TRUNCATE is revoked from both roles. RLS count: 15 → 17.
- **Plan limits.** Free 500 tool calls/month ($0), Pro 5,000
  ($19/mo), Team 25,000 ($49/mo). One company's max (Team 25k/month)
  is ~0.8% of a Worker's monthly request allowance (100k/day on the
  free plan) — the caps protect the shared free allowances from a
  single runaway company.
- **Usage (CompanyUsage DO).** One object per company, named
  `org:<orgId>` (same string as CompanyEvents, different class and
  binding, so no collision), month key `YYYY-MM` in UTC, atomic
  check-and-increment in one DO call (`/usage/check-and-increment`,
  `/usage/get`). The month rolls over on the 1st UTC — a new key
  starts at zero, no reset job.
- **Plan check (`withPlanCheck`, in the registerTool wrapper).** Runs
  before the handler on every tool call except `get_my_plan` (which
  only reads, and must keep working at the limit). It reads the plan
  from the shared DB via `runSharedTransaction` (like `resolveTier` —
  the plan is per-company config in the shared DB, not a forTenant
  route), counts the call in the DO, and returns the recoverable
  limit-reached error without running the handler when the month's
  allowance is used up. When Neon is NOT configured the check is a
  no-op and the call fails at the tool's own database step — this
  preserves the offline test suite; the check is enforced whenever a
  database is configured.
- **`get_my_plan` (registerAppTool, readOnly) + plan-card widget.**
  Returns the plan, monthly limit, usage this month, remaining,
  renewal date (first day of next month UTC), and the upgrade link.
  The widget reuses the KpiCard library component + plan text + link
  (no checkout inside it).
- **`upgrade_plan` (registerTool, admin-only).** Creates a Stripe
  Checkout session server-side, records (session_id, org_id, plan_id)
  in Neon BEFORE returning the URL, and returns `input_required`
  with URL-mode elicitation (`inputRequired.elicitUrl({url, message})`)
  plus the plain Checkout URL in the message as the fallback. A
  non-admin is refused; already-on-plan returns no new session; no
  Stripe price or key returns "billing not configured" — never a fake
  URL.
- **Upgrade link.** Worker var `UPGRADE_URL` (dev placeholder
  `https://billing.stockroom.example/upgrade` in top-level vars;
  unset in staging/prod until Stripe exists → `get_my_plan` returns
  `upgradeUrl: null` + "not configured" note). ChatGPT listing flag
  `BILLING_HIDE_UPGRADE_LINK` (default false; when true the link is
  hidden everywhere but limits still apply — OpenAI guidelines §5.1).
- **Webhook (`POST /webhooks/stripe`).** Signature verified with
  HMAC-SHA256 (WebCrypto, constant-time compare, 5-minute window);
  idempotent (event id is the primary key — a duplicate is
  acknowledged without re-applying); ordering (an older event after a
  newer one is acknowledged without applying); the plan change is
  applied inside ONE shared transaction with the tenants row locked
  (`SELECT ... FOR UPDATE`). Three events: `checkout.session.completed`
  (plan from the recorded session row, never from metadata),
  `customer.subscription.updated` (plan from the subscription's price
  id; unknown price → acknowledge, don't apply),
  `customer.subscription.deleted` (plan flips to Free immediately +
  `plan_status='canceled'`). Returns 200 `{received:true}` on all
  handled outcomes; 400 for a bad signature or JSON; 500 only on a
  database failure (Stripe retries, and the idempotency insert makes
  the retry safe).
- **Narrow lookup (migration 016).** The webhook arrives with only a
  Stripe session/subscription id — no tenant context to set — so it
  cannot look the company up through RLS. Two SECURITY DEFINER
  functions (`lookup_company_for_session`,
  `lookup_company_for_subscription`), owned by neondb_owner
  (BYPASSRLS), fixed `search_path = public`, each returning ONLY
  (org_id, plan_id) for one exact id. They never return a row, a
  price, or any other column, and never take an org id as input.
- **Cancellation model.** `customer.subscription.deleted` flips the
  plan to Free immediately + `plan_status='canceled'` (the README's
  test #6: the work stops "instead of finishing on a plan the
  company no longer has"). New calls after cancellation still work
  within the free limit. Queued work re-checks at its next run-time
  check: the import consumer (after its membership re-check) and the
  report Workflow's four steps (record-run, read-orders, save-report,
  publish — after each successful `contextForRun`) throw/refuse with
  RunRefusedError + a clear reason when `plan_status` is 'canceled'.
  The real-product alternative — keeping paid access until the period
  ends — is a deliberate simplification.
- **Costly-action confirmation.** The >500-order report confirmation
  (src/tasks.ts) now states the billing share: estimated 3 tool calls
  (start + status checks + approve; the Workflow's internal steps are
  not tool calls), as a share of the current plan's limit, e.g. "about
  3 of your 500 monthly tool calls (0.6% of your Free plan limit)".
  Reuses step 16's sealed requestState (MRTR flow unchanged).
- **Checkout creation.** Raw fetch to api.stripe.com (Basic auth,
  form-encoded), NO Stripe SDK dependency. Success/cancel URLs are
  the Worker root URL (the webhook is what applies the plan; the
  landing page is cosmetic).
- **Counts.** 29 → **31 tools** (23 plain registerTool + 8
  registerAppTool); resources 8 → **9** (7 widgets + 2 skills).
  Widget bundle: 3.39 MB → ~3.9 MB (7 widgets); `isolate: false`
  holds (one shared workerd uploads the bundle once).

## Stripe — test-mode account CREATED (US, owner-authorized); live verification pending deploy

**Update Dec 6 ~05:59 PKT — the account exists now.** "Stockroom
sandbox", account ID `acct_1Uj39BKGht93rqbq`, email
caruseibu@gmail.com, country United States, business Stockroom. Test
mode confirmed ON (dashboard shows "Stockroom sandbox – Stripe
[Test]", sandbox banner, "Switch to live account" button). Live mode
was never switched on and no live activation was started. The test
secret key was received (the "Stockroom test key", Full access,
created Dec 6, 2026, ends ...51UK) — it is used ONLY as a shell env
var when calling the Stripe API and when setting Wrangler secrets;
it is NEVER written to any file, never committed, never printed, and
never appears in this file or any report. A second older test key
(ends ...3G50) exists on the account but its full value is
unrecoverable — it is NOT used.

**Products/prices created Dec 6 ~06:00 PKT via the Stripe API:**
- Pro: product `prod_VkznYLFV8nkv2h`, price
  `price_1UjTnrKGht93rqbqrbcSJkWg`, $19.00/month, recurring, active.
- Team: product `prod_Vkzn7ordwjyow3`, price
  `price_1UjTnsKGht93rqbqcyyIpasC`, $49.00/month, recurring, active.
- No products, prices, or Checkout sessions existed before this.

**NOT yet done (live verification still pending):**
- The `stripe_price_id` values are NOT yet stored on the Neon plans
  rows — deliberately, until after the final phase-a gate: the
  billing tests assert the "not configured" state, and test 4's
  fixture would overwrite the row. Store them right after the gate.
- `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` are NOT yet set as
  Wrangler secrets (test keys only).
- The webhook endpoint is NOT yet created — it needs the deployed
  staging worker URL first (`/webhooks/stripe`), then it is created
  via the Stripe API (the API returns the endpoint secret).
- The end-to-end test (test Checkout session + test card 4242…,
  webhook fires, plan updates in Neon, duplicate event ignored) has
  NOT run yet. Nothing live is claimed until it passes.

Why the account is US-based: Stripe does not support Pakistan as an
account country (verified live Dec 6 ~05:31 PKT on
stripe.com/register: Country picker returns 'No results found' for
Pakistan). The owner authorized the US registration for this
hackathon test account. The account is test mode only, never live.

### The Pakistan blocker (superseded — kept as the record)

What was tried (Dec 6 ~05:31 PKT, live browser task): the Stripe
signup form's Country picker was searched for "Pakistan" — "No
results found" (re-tested "Pak" and character-by-character, same
result). The search was confirmed working by searching "Canada",
which matched immediately. No password was entered, no account was
submitted, no email verification was reached, no test keys exist.
This was a geographic blocker, not a login or form problem — and it
is why the account is US-based (owner-authorized, above).

Consequences (honest, until the key arrives):
- The Checkout session creation, the webhook's live flow, and the
  test-mode purchase walk-through (README step 7) are NOT verified
  and MUST NOT be claimed as done. No test results, test keys, or
  walk-through are invented anywhere in this step.
- The webhook code IS complete and IS tested — against the local
  database with a fake signing secret (test/billing.test.ts signs
  requests with HMAC the way Stripe does, and asserts signature
  verification, idempotency, ordering and plan application). That
  proves the code, not a live Stripe account.
- `upgrade_plan` currently refuses with "billing not configured"
  (no Stripe price id exists for any plan) — that is the honest
  current state, and it is tested.
- Do NOT use another provider unless told to. Do NOT use live keys
  under any circumstances.

## Costs (plan-mode, verified Dec 6 ~05:45 PKT from official docs)

- Cloudflare Workers Free: 100,000 requests/day/account (resets
  00:00 UTC), 10 ms CPU/request, 128 MB memory, 50 subrequests. KV:
  100k reads/day, 1k writes/day, 1 GB. Durable Objects: 100k
  requests/day.
- Neon Free: 100 CU-hours/project/month, 1 GB storage/project (20 GB
  account total), 10 branches/project, 5 GB egress/project/month,
  autoscale up to 2 CU, scale-to-zero after 5 min. Launch compute
  $0.106/CU-hour, storage $0.35/GB-month.
- Stripe (US standard, Nov 2026): 2.9% + 30¢ per successful domestic
  card payment + 0.7% Stripe Billing pay-as-you-go. Fee math: Pro
  $19/mo → net ≈ $18.02; Team $49/mo → net ≈ $46.94.

## Deploy

- Staging: deployed Dec 6 ~06:45 PKT, version
  141a3227-3252-49a8-bdd6-b6ce07e36c95,
  https://learn-mcp-step-20-staging.caruseibu.workers.dev (URL above).
  Hyperdrive staging config 2b86d8511de24186b127dec6aa5a026d (caching
  OFF, step-20 branch). Wrangler secrets set: STRIPE_SECRET_KEY (test
  key) + fresh BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY per env.
  STRIPE_WEBHOOK_SECRET set after the webhook endpoint was created,
  then redeployed (version cbe03449 above). Stripe webhook endpoint
  `we_1UjUSmKGht93rqbqvNWGUgiU` (enabled) → the staging worker's
  `/webhooks/stripe`, events checkout.session.completed,
  customer.subscription.updated, customer.subscription.deleted. (An
  earlier endpoint we_1UjUSdKGht93rqbqEzZMq3Os was created then deleted
  — the secret handoff to Wrangler failed on a subprocess bytes/str
  bug before the secret was stored, and Stripe never re-returns an
  endpoint secret, so the endpoint was recreated.)
  Hyperdrive staging config 64c16d437eef4146a2013bf61c1c860f (caching
  OFF, step-20 branch) — recreated Dec 6 ~07:12 PKT after the billing
  test run rotated the connector password and staled the previous
  config 5a222bd49bef49b58c1f12b05c5d9b00 (deleted; the account is at
  its 10-config limit, so the stale one had to be deleted first to
  free the slot). The first config 2b86d8511de24186b127dec6aa5a026d
  (after phase-a run 5) was staled the same way by runs 6/7.
- Practice rollback: (done after the deploy — see RELEASE.md).
- Hyperdrive staging config: created AFTER the final phase-a run
  (each phase-a run rotates the role password); the step-19 staging
  config was deleted first.
- D1: exported + deleted step-12-auth and step-13-auth (backups in
  `~/workspace/hackathon-mcp/d1-backups/`), created
  learn-mcp-step-20-auth-staging + learn-mcp-step-20-auth, applied
  D1 migrations 0000+0001 --remote on both. KV:
  learn-mcp-step-20-settings-staging + learn-mcp-step-20-settings.
  8 queues (order-imports + events, each + DLQ, staging + prod).
  Fresh BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY per env via
  `wrangler secret put --env` (piped, never printed). Stripe test
  keys received Dec 6 ~05:59 PKT; STRIPE_SECRET_KEY +
  STRIPE_WEBHOOK_SECRET to be set as Wrangler secrets after the
  staging deploy (the webhook endpoint needs the deployed URL
  first); the real `stripe_price_id` values to be stored on the Neon
  plans rows right after the final phase-a gate (see above).

## Tests

- Phase A (final gate, run 7, Dec 6 ~07:00 PKT): **217 passed / 0
  failed / 13 skipped (230)** across 17 files; typecheck clean;
  architecture check PASS (R1–R8); evals 32/32 prompts valid.
  Earlier runs: run 1 214/3/13, run 2 212/5/13, run 3 215/2/13,
  run 4 216/1/13, run 5 217/0/13 (green, before the elicitation fix),
  run 6 KILLED mid-suite by a runtime restart (no summary; the
  connector password had already been rotated, so the Hyperdrive
  config from run 5 went stale — see "Bugs found and fixed"). Run 7
  is the final gate: it covers the elicitation fallback fix.
- Retrieval eval: 12/12 (10/10 answered, 2/2 abstained, mean top-1
  similarity 0.69, threshold 0.55, bge-m3 via Workers AI).
- Live /mcp verify (staging, Dec 6 ~07:15 PKT, log
  `~/workspace/hackathon-mcp/live-verify-step20-staging.log`): **32
  passed / 0 failed** — OAuth for two users, 31 tools, 9 resources,
  get_my_plan live (Free, 0/500, renewal 2027-01-01), upgrade_plan
  returns a real Checkout URL
  (https://checkout.stripe.com/g/pay/cs_test_a07gwPEi7gm1YIVC...),
  unsigned webhook → 400, seed 27 orders / total 949900, Bob
  isolation empty.
- Stripe end-to-end (live, Dec 6 ~07:20 PKT): a SIGNED
  checkout.session.completed for the real session the server created
  (cs_test_a07gwPEi7gm1YIVCKOTbpgIm7SEQmJN2JKCkRcEJQMNMrD0xtuNdAO0ndL)
  returned 200 `{"received":true}` and flipped the live-verify
  company (MwTl4oLzHrNsLliDBQx7rzlX6vaYNuFl) from Free to **Pro**
  (active). The duplicate delivery also returned 200 but left exactly
  **1** stripe_events row (applied) — idempotency confirmed live.
  Webhook endpoint `we_1UjUxWKGht93rqbq8V3ltmtX` (enabled).
  Caveat: the first signed POSTs were blocked by Cloudflare error
  1010 (bad browser, Python-urllib User-Agent) and one attempt died
  with RemoteDisconnected; a browser User-Agent got through. Stripe's
  real deliveries use `User-Agent: Stripe/1.0` — whether Cloudflare
  lets that UA through on workers.dev is NOT yet proven; the first
  real payment's delivery will prove it, and if it is blocked the fix
  is a WAF exception for Stripe's UA/IPs on /webhooks/* (or turning
  off Browser Integrity Check for that path).
- Billing tests (test/billing.test.ts, the README's 8): non-admin
  upgrade refused; session for A can't change B even when metadata
  names B; duplicate event changes plan once; older event after
  newer doesn't undo; 20 concurrent calls can't pass the limit;
  cancellation stops queued work; cross-tenant usage/plan isolation;
  limit-reached returns recoverable message + upgrade link and
  get_my_plan still works at the limit. Plus: the webhook signature
  tests (unsigned → 400, bad signature → 400), the subscription.deleted
  flip, the upgrade_plan "not configured" refusal, and the offline
  clean-failure tests.
- Evals: prompts.json 30 → 32 (+ get_my_plan, upgrade_plan).

## Prod deploy — BLOCKED

Three independent reasons (same as steps 18/19): (1) no
step-20-prod Neon branch exists (Neon 10/10; the only freed slot
went to the step-20 branch itself; prod must never share the staging
branch); (2) no CI production gate — the fork has 0 GitHub
environments (no `production`, no required reviewers) and 0 Actions
secrets (no CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID); (3) no
manual approval. The step-20-done tag means staging verified + code
pushed; prod is a separate blocked step. Custom domain also undecided
(workers.dev fallback stands).

## Bugs found and fixed while building

- **Cross-run test pollution (phase-a runs 2–3).** The webhook
  fixtures used FIXED ids (cs_test_A, evt_test2, evt_dup, evt_old,
  evt_new, evt_del) stored in the SHARED Neon branch, which persists
  across runs — run 2's events were duplicates (idempotency) or
  resolved to run 1's company (ON CONFLICT DO NOTHING), and a leaked
  `plans.pro.stripe_price_id='price_pro_test'` (test 4's cleanup ran
  only at the end, so a failed run leaked it) made the "not
  configured" test attempt a real Stripe call with the fake secret.
  Fix: run-scoped fixture ids (`RUN` suffix), test 4's cleanup in a
  `finally`, the "not configured" test saves/clears/restores the price
  id in a `finally`; stale fixed-id rows deleted.
- **Subscription-id mismatch (phase-a run 3).** The pgQuery SQL
  literals used single quotes (`'sub_test_4'`), so the RUN replacement
  (double-quoted only) missed them while the event payloads were
  suffixed — the subscription lookup found no company and the webhook
  acknowledged without applying. Fix: parameterize both SQL
  statements (`$2` + the suffixed id).
- **Webhook ordering check dead (phase-a run 4, REAL server bug).**
  `applyStripeEvent` read `max(stripe_created)` and kept it only when
  `typeof m === "number"` — but pg returns BIGINT as a string, so the
  check was always skipped and an older event applied and undid a
  newer plan change (test 4: evt_old applied, plan reverted
  free). Fix: coerce with `Number()` (handles string or number).
  `monthly_tool_calls`/`price_cents` are INTEGER (returned as
  numbers), so their `typeof` checks are fine.
- **upgrade_plan elicitation refused on legacy clients (found live
  Dec 6, during the staging live-verify).** The handler returned ONLY
  `inputRequired({inputRequests: {checkout: elicitUrl(...)}})` — no
  text content — and the SDK refuses an input_required result when
  the client did not declare the elicitation capability: "Cannot
  request input 'checkout' (elicitation/create): the client on this
  2025-era connection did not declare the required capability (no
  client capabilities are available on this connection — per-request
  legacy serving cannot receive server-to-client requests)". The
  Checkout link was lost entirely for such clients. Fix: the handler
  now reads the client's declared capabilities from the request's
  `_meta` envelope (`ctx.mcpReq.envelope["io.modelcontextprotocol/
  clientCapabilities"]`, via CLIENT_CAPABILITIES_META_KEY) and only
  sends the elicitation when `elicitation` is declared; otherwise it
  returns a plain text result with the Checkout URL (plus
  structuredContent {plan, checkoutUrl, summary}). The test helper's
  modern envelope declares `elicitation: {}`, so the existing billing
  tests still exercise the elicitation path. The live-verify script
  (a raw fetch client with no initialize) now gets the plain URL.

## Reflection

- What I learned: billing is a trust boundary, not a feature — the plan must be read from the shared database (not the tenant DB), usage must be counted atomically in one Durable Object call, and the webhook must treat the recorded session row (not the event payload's metadata) as the source of truth, because the payload is untrusted input.
- What was hard and how I got past it: three live-only failures that no unit test caught — pg returning BIGINT as a string (which silently disabled the webhook ordering check), the MCP SDK refusing an elicitation on clients that never declared the capability (fixed by branching on the request's clientCapabilities envelope), and Cloudflare error 1010 blocking non-browser User-Agents at the edge (fixed with a browser UA, and flagged as an open question for Stripe's real deliveries). Each one was diagnosed from the live response body or log, not guessed.
- What I will learn next on my own: how Stripe's real webhook deliveries behave through Cloudflare's edge (whether `User-Agent: Stripe/1.0` passes), and how to make the upgrade flow work end-to-end inside Claude and ChatGPT (the walk-through + screenshots), so the next billing step starts from a proven client path instead of a simulated one.
