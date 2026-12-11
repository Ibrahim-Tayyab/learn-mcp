# Step 21 — NOTES.md (Capstone: Stockroom Inventory)

> **Live staging server:** https://learn-mcp-step-21-staging.caruseibu.workers.dev/mcp
> (Worker `learn-mcp-step-21`, staging env, deployed version
> `d75444c6-c9d7-4d59-ac33-5cb762f58387`, verified live Dec 9, 2026.)
>
> **✅ STAGING IS LIVE AGAIN as of Dec 9, 2026 ~01:46 PKT.**
> The staging database died Dec 8 at 13:59 PKT (Neon branch expiry),
> was rebuilt Dec 8 ~19:25 PKT (new branch, auto-delete Never), then
> fixed twice (elicitation Dec 8 ~20:07, UUID-in-text Dec 9 ~01:16),
> and finally re-verified end to end Dec 9 ~01:46 PKT: full test suite
> 174 passed / 0 failed / 7 skipped (phase-a), live `/mcp` verify
> 91 passed / 0 failed, audit log exactly 16 rows, and the full PO
> lifecycle (draft → approved → sent) proven live in BOTH Claude and
> ChatGPT. The Dec 9 client demo beats are all green — see the
> verification table. The demo video is DONE Dec 9
> (`demo/demo-video-PLACEHOLDER.mp4`, 1:40) and the 5 acceptance
> tests PASSED 5/5 Dec 9 — run live by Muse on Carlo's Dec 9 ~22:34
> PKT instruction (see Acceptance tests).
>
> **Status: M0–M8 COMPLETE and verified (Dec 7, re-verified Dec 9).
> CLIENT.md APPROVED Dec 8, 2026 and re-confirmed Dec 9 ~02:04 PKT
> (voice call — Carlo: "All all approved"); price SETTLED as the
> $49–$99/mo range (PKR 14,000–28,000/mo). Staging re-verified live
> Dec 9 ~02:05 PKT (GET / 200; POST /mcp returns proper JSON-RPC
> "missing authorization header"). M9–M10: live demo DONE Dec 9 (run
> by Muse on Carlo's Dec 9 ~22:34 PKT instruction — do not wait for
> Dec 10/12, finish everything), 5 acceptance tests PASSED 5/5 Dec 9
> (same live run, see below); `chatgpt.png` IS DONE Dec 11 — a real
> ChatGPT screenshot was recovered from the Dec 8 21:45 UTC thread
> (see Screenshots). The Dec 9 ChatGPT export pages remain blank —
> they were never used as proof. Defence recordings
> in Carlo's own voice are now CONDITIONAL — Carlo records and swaps
> them in only if Sir says his own voice is needed (Dec 9 ~22:35 PKT
> order; the placeholder version is the shippable version). The
> ≤3-minute final demo video IS DONE Dec 9
> (`demo/demo-video-PLACEHOLDER.mp4`, 1:40) and `claude.png`
> IS DONE (plus 3 more Claude screens). Staging branch push is DONE
> (staging/main `2fb3e69`, verified live). Nothing is deployed to
> prod, the Google Form is NOT submitted, and no PR was opened on
> `panaversity/learn-mcp`.

## What this is

Stockroom Inventory — the capstone product for the fictional client
**Stockroom** (a startup selling AI-native back-office software to small
distributors and retailers). It is the second Stockroom product: steps
01–20 built the sales assistant; step 21 builds inventory + purchasing
for the same tenants. The first real client for the capstone is
**UrbanNest Furniture** (fictional brand name for the owner's real
furniture distribution/retail business — see `CLIENT.md` in this
folder, also kept at `~/workspace/hackathon-mcp/step-21-prep/`.
CLIENT.md is APPROVED — Dec 8, 2026, re-confirmed Dec 9 ~02:04 PKT —
and its §5 records the Dec 9 acceptance-test results, 5/5 PASSED.)

The client problem, in the owner's words (CLIENT.md §2, approved
Dec 8, 2026): stock is tracked by hand — a paper register, WhatsApp
chats with the workshops, and memory. Nobody else knows the full
picture when the owner is out. The product answers the same questions
in a chat, from one ledger.

## What was built (M0–M8)

- **41 tools** (`src/index.ts`, `src/inventory.ts` + the step-20 tools
  kept): products, stock levels derived from the movements ledger
  (never a stored mutable number), suppliers, purchase orders
  (draft → pending approval → approved → sent → received), stock
  movements, supplier-terms search by meaning, CSV price-list import,
  inventory summary, company playbook.
- **5 widgets** (`ui://stockroom/`): stock-table, reorder-form,
  purchase-order-card, kpi-dashboard, kpi-card.
- **2 skills** (`skill://stockroom/`): weekly-reorder-review (the
  done-for-you reorder check) + per-company playbook.
- **PO-draft Durable Object** (`UserState`): per-user draft + the
  20-writes/min rate limit.
- **CSV import via Queues** + DLQ (`learn-mcp-step-21-price-imports-*`).
- **Data model** (Neon migrations `017_inventory_schema.sql`,
  `018_inventory_search.sql`, `019_user_ids_text.sql`,
  `020_inventory_playbook.sql`, on top of 000–015): products, suppliers,
  stock_movements, purchase_orders + lines, supplier documents with
  pgvector embeddings. Stock is derived from movements; forced RLS on
  every business table; the connector role has no `BYPASSRLS`.
- **Removed from the step-20 copy (M1 clean base):** the 20
  sales/billing tools, Stripe, Workflows and the events system.
  Inventory is invoiced monthly, not self-serve billing — keeping them
  would have added a charging path the client never asked for.
- **Security** (`SECURITY.md`): HMAC-sealed elicitation confirmations
  bound to company + user + tool + arguments + expiry, `requireScopes`,
  audit log, injection tests. The injection test passes.
- **Evals:** 25-prompt inventory set (`evals/inventory-prompts.json`,
  automated part 25/25 valid), per-tool sets (`evals/prompts.json`,
  `evals/dashboard-prompts.json`), supplier-terms retrieval eval
  (12/12 with the test embedder, recorded in M7).

## Architecture

```mermaid
flowchart TB
    subgraph Clients
        C1[claude.ai / Claude Desktop]
        C2[ChatGPT — custom MCP server]
    end
    subgraph Worker["Cloudflare Worker learn-mcp-step-21"]
        MCP["/mcp — createMcpHandler, MCP SDK v2\nStreamable HTTP"]
        AUTH["Better Auth + D1\n(org plugin, roles staff/manager)"]
        TEN["Tenant module\n{orgId, userId, role} from token\nre-read from D1 every request"]
        TOOLS["Tools (Zod 4, registerTool)\n+ App tools (registerAppTool)"]
        WID["Widgets (React, ui://)\nStockTable, ReorderForm,\nPurchaseOrderCard, KpiDashboard"]
        SKL["Skills ext\nweekly-reorder-review\n+ per-company playbook"]
        DO["Durable Objects\nUserState (PO draft + rate limit)"]
        Q["Queues\nprice-list / stock-count import\n+ DLQ"]
        SRCH["Search (pgvector)\nsupplier terms + catalog"]
    end
    subgraph Data
        NEON[("Neon Postgres\nstep-21-capstone branch\n3NF + forced RLS")]
        D1[("D1 learn-mcp-step-21-auth\nsign-in data only")]
        KV[("KV settings cache\norg:<orgId>:settings")]
        AI["Workers AI bge-m3\n1024-dim embeddings"]
    end
    C1 --> MCP
    C2 --> MCP
    MCP --> AUTH
    MCP --> TEN
    TEN --> TOOLS
    TOOLS --> WID
    TOOLS --> SKL
    TOOLS --> DO
    TOOLS --> Q
    TOOLS --> SRCH
    TOOLS --> NEON
    AUTH --> D1
    TEN --> KV
    SRCH --> AI
```

Boundaries are enforced by `ARCHITECTURE.md` + `scripts/check-architecture.sh`
(R1–R8, layout): only the tenant module opens a transaction or sets the
tenant; tools never import the database driver; the company comes only
from the verified token, never from tool input. The check passes.

## Verification (proof, not claims)

| Check | When | Result |
|---|---|---|
| Full test suite, real Neon branch (phase-a, `operator/phase-a-step21.sh`) | Dec 7, 2026 (M7/M8) | **14 files, 171 passed, 7 skipped, 0 failed** (first run); second run also exit 0 |
| Test suite, offline re-run (no `NEON_TEST_URL` in this session — the DB tests skip themselves) | Dec 8, 2026 (M10) | **14 files, 117 passed, 61 skipped, 0 failed** |
| Typecheck (`wrangler types && tsc`) | Dec 8, 2026 | Clean, 0 errors |
| Architecture check (`scripts/check-architecture.sh`) | Dec 8, 2026 | **PASS (R1–R8, layout)** |
| Eval prompt validation (`npm run evals`, part a) | Dec 8, 2026 | **25/25 prompts valid**; part (b) choice-only SKIP (no Anthropic key); part (c) live SKIP (no MCP token) |
| Supplier-terms retrieval eval | M7 (recorded) | **12/12 with the test embedder**; could NOT be re-run Dec 8 — `NEON_URL` was not available in this session (no branch URL on disk) |
| Live `/mcp` verify, staging (full OAuth for two users, 41 tools, 7 resources, stock + PO lifecycle, Alice/Bob isolation, audit log 16 rows) | Dec 7, 2026 17:39 PKT | **81 passed / 0 failed**, twice (first on version `c8904038`, again on the final `79b1f79a` after the rollback drill). Log: `~/workspace/hackathon-mcp/live-verify-step21-staging.log` |
| Staging worker live check (M10) | Dec 8, 2026 ~10:32 PKT | GET `/` 200 with the step-21 banner; unauthenticated POST `/mcp` 401; deployed version confirmed `79b1f79a-14f7-482f-869c-7a0237b842e8` via `wrangler deployments list --env staging` — this check was BEFORE the branch expiry below |
| Staging database probe (authenticated) | Dec 8, 2026 ~18:50 PKT | **DATABASE DEAD.** Worker up, auth/D1 alive (full OAuth flow works), but every Neon call fails: MCP `initialize` → HTTP 500, `tools/list` → 0 tools (was 41), `list_products`/`list_suppliers`/`create_product` → `-32603: password authentication failed for user 'stockroom_connector'`, `get_inventory_summary` → `Connection terminated unexpectedly`. No seed data reachable, no writes possible. Cause: the `step-21-capstone` Neon branch auto-deleted Dec 8 13:59 PKT; Hyperdrive points at a dead branch |
| Staging rebuild (new branch + migrations + reseed + Hyperdrive + redeploy + re-verify) | Dec 8, 2026 ~19:25 PKT | **DONE — 81 passed / 0 failed.** New branch `step-21-capstone` (`br-square-flower-bd1cqupo`, parent `step-11`, auto-delete **Never**). Migrations 010–015 + 017–020 applied; seed verified (3 suppliers, 17 products, 50 movements, 4 POs). Test-side rate-limit fix only (61s sleep in the `adjust_stock` test; product limit untouched, no assertion changed) → phase-a 171/0/7. Hyperdrive re-created `b324d98225034b7cb977fb86569fc2a8` (caching OFF). Deployed version `08d51152-3b30-46ee-aa66-9ddf39836c13`. Live verify **81/0**. Log: `~/workspace/hackathon-mcp/live-verify-step21-staging-rebuild.log` |
| Elicitation fix (plain-text confirmation fallback) | Dec 8, 2026 ~20:07 PKT | **DONE — 172 passed / 0 failed / 7 skipped (phase-a), live verify 81/0.** Root cause: MCP SDK v2.4.0 throws -32021 when a gated tool returns an elicitation form to a client that does not declare `elicitation.form` (Claude/ChatGPT web). Fix: `clientDeclaresElicitationForm()` in `src/request-state.ts` + plain-text `needs-confirmation-plain` path carrying the same sealed token; elicitation-capable clients keep the form path. No tool ungated, rate limit unchanged, sealed-token security preserved. Regression test added (`test/security.test.ts`). Hyperdrive re-synced in place (same config `b324d982…`). Deployed version `3bd6fc60-38e2-4251-b4de-21d6347ee29a`. Log: `~/workspace/hackathon-mcp/live-verify-step21-staging-elicitation-fix.log` |
| UUID-in-text fix (PO + product IDs visible in list text) | Dec 9, 2026 ~01:16 PKT | **DONE — live verify 90 passed / 0 failed / 1 skipped.** Gap: `list_purchase_orders` / `list_products` text omitted the UUID/ID (only `structuredContent` carried it), so Claude/ChatGPT could not approve/send or receive stock. Fix: 4 display-only edits in `src/index.ts` — list + create text now ends `— ID: <uuid>`. No tool signatures, no rate limit, no state machine changed. 2 regression tests added (`test/inventory.test.ts`). Direct-MCP proof on throwaway orgs: product ID extracted from list text, stock received; PO UUID extracted from list text, submit → approve → send all succeed. Deployed version `97e8693f-592a-42bf-81c0-516d7139c72c`. Log: `~/workspace/hackathon-mcp/live-verify-step21-staging-po-uuid-fix.log`. Phase-a could NOT run at this point (`NEON_URL` unavailable in the session); Hyperdrive correctly NOT re-synced (no password rotation had happened). |
| Client demo, first run (Claude + ChatGPT, staging `3bd6fc60`) | Dec 9, 2026 00:36–00:55 PKT | **MOST BEATS GREEN, Beat 3b FAILED HONESTLY.** Claude: stock check 3 sofas (Low) ✓, low-stock reorder suggestion ✓, PO-20261208-0001 drafted (2 sofas, Rs. 170,000) ✓, delivery as a DIRECT receipt (stock 3 → 5) ✓, KPI close (3 SKUs, 1 low, 1 open PO, 14 total) ✓. Beat 3b (approve/send) FAILED: `list_purchase_orders` text showed no UUID and `get_purchase_order` needs a UUID, so the PO stayed DRAFT. ChatGPT: Beat 1 first answered stale "3" from memory, corrected on re-ask to live 5. Evidence: thread PDFs + extracted PNGs in `screenshots-dec9/` (9 Claude pages, 2 ChatGPT pages, 1 server home). **ChatGPT PDF/PNG answers are BLANK** — the export shows "ChatGPT said:" labels but no answer text; do not present a blank-answer image as `chatgpt.png`. |
| Client demo, re-run (Claude + ChatGPT, staging `97e8693f`) | Dec 9, 2026 01:18–01:24 PKT | **ALL BEATS GREEN.** Claude: PO UUID now visible in list text (`e7c68faa-eca1-452e-b81b-ec3540cb1b14`); submit → `pending_approval`, approve (sealed-token retry) → `approved`, send → `sent`. KPI re-verified: 3 SKUs, 1 low, 1 open PO, 14 total (5/5/4). ChatGPT: live 5 sofas (not the old 3), PO approved and sent at 8 Dec 2026 20:20 UTC (01:20 PKT Dec 9), received 0/2, KPI 3 SKUs / 1 low / 1 open PO / 14 total — matches Claude exactly. **Honest notes:** the 2 sofas were received as a DIRECT receipt (not against the PO), so the PO line received quantity is 0/2 and the PO must NOT be received against (would make 7 sofas). Unit cost Rs. 85,000 is a placeholder; stock value is 0 (no true unit cost recorded). ChatGPT embedded widgets timed out ("Get one purchase order timed out", etc.) but text answers were live and matched Claude. No new PDF/PNG file was saved by this re-run (the browser cannot write PNGs; its PDF reference did not land in the workspace) — the evidence is the exact answer text + the retained threads. |
| Full test suite, real Neon branch (phase-a, `operator/phase-a-step21.sh`) | Dec 9, 2026 ~01:46 PKT | **14 files, 174 passed, 7 skipped, 0 failed, exit 0, 502.83s.** Expected 174/0/7 (172 baseline + 2 new UUID-in-text tests). No test skipped, loosened, or deleted. Log: `/tmp/phase-a-dec9.log` (also recorded in `~/workspace/hackathon-mcp/live-verify-step21-staging-phasea.log` run context). Carlo's live org verified UNCHANGED 3 times (before phase-a, after phase-a, after live verify): org `Z6j634dbuRTUnc23BUzaBf35rXlhoBta`, BED-DBL 5 ok, DIN-6S 4 ok, SOFA-3S 5 low = 14, PO-20261208-0001 still "sent". |
| Hyperdrive re-sync + redeploy + live verify (after phase-a) | Dec 9, 2026 ~01:46 PKT | **DONE — live verify 91 passed / 0 failed / 0 skipped, exit 0.** Hyperdrive config `b324d98225034b7cb977fb86569fc2a8` updated IN PLACE (same id, caching OFF, user `stockroom_connector`; fresh connector password set in-process only). Phase-a was NOT re-run after the re-sync. Redeployed version `d75444c6-c9d7-4d59-ac33-5cb762f58387`, bound to Hyperdrive `b324d982…`. Live verify **91/0/0** (first run 86/5 — 4 were the known 20/min rate-limit window and 1 was a verify-harness bug using a nonexistent `status` column; only the harness was fixed — retry 65s + retry "no result on confirm", audit query corrected to `result`; no product code changed). **Audit log: exactly 16 rows** at the checkpoint (run-2 Alice org); a post-run direct query shows 21 (16 + 5 proof-phase writes) — consistent. Direct-MCP UUID proof on the redeployed staging: PASS (product ID + PO UUID from list text, submit → approve → send). Log: `~/workspace/hackathon-mcp/live-verify-step21-staging-phasea.log` |
| Staging live re-verify (fast finish) | Dec 9, 2026 ~02:06 PKT | **LIVE.** GET `/` 200 with the step-21 banner ("Stockroom MCP server (step 21 — capstone: Stockroom Inventory...)"); unauthenticated POST `/mcp` returns proper JSON-RPC `-32000 "missing authorization header"`. Carlo re-confirmed CLIENT.md + the $49–$99/mo price range on a voice call ~02:04 PKT ("All all approved"). No code changed in this check. |
| 5 acceptance tests, live run (Muse, on Carlo's instruction) | Dec 9, 2026 ~22:36–22:40 PKT | **5/5 PASSED.** Test 1: `get_stock_level` SOFA-3S-001 → 10 on hand. Test 2: `list_low_stock` → Table Lamp 2 vs reorder 4, `suggestedQty: 4`. Test 3: PO `PO-20261209-0001` draft → approved (owner, sealed confirmation) → sent. Test 4: receive 10 lamps → stock 2 → 12. Test 5: staff member CAN check stock, CANNOT approve ("Forbidden: only company managers (admins)…") and CANNOT change a price (lamp still 4,900). Fresh throwaway orgs/accounts; audit log `~/workspace/hackathon-mcp/step-21-placeholders/acceptance-tests-dec9.log`. Run by Muse on Carlo's Dec 9 ~22:34 PKT instruction (do not wait for Dec 10/12) — Carlo may re-try each test live himself later. |
| Practice rollback (staging) | Dec 7, 2026 | Practiced: rolled back to `aff5b1c7`, then redeployed to `79b1f79a`; live verify re-run 81/0. Lesson recorded: secrets are versioned — a rollback must go to a version created AFTER the secrets were set (see RELEASE.md) |
| Secret scan of the commit | Dec 8, 2026 (M10) | Clean — no connection strings, tokens, keys or `.dev.vars` in the tree (`.dev.vars` is gitignored) |

## Setup steps for a new client

For a new distributor/retailer taking Stockroom Inventory (same steps
the staging deploy followed; see `RELEASE.md` for the release flow):

1. **Fork + code:** clone the fork, `cd step-21-capstone-mcp-app`,
   `npm install`. The step is self-contained — no imports from other
   step folders.
2. **Auth secrets:** copy `.dev.vars.example` to `.dev.vars` with a
   newly generated `BETTER_AUTH_SECRET` (never commit `.dev.vars`).
   Set `BETTER_AUTH_SECRET` + `REQUEST_STATE_HMAC_KEY` as Wrangler
   secrets per env (`wrangler secret put --env staging`).
3. **Database:** create a Neon branch (from step-11, or a new Neon
   project) and apply migrations 000–015 + 017–020
   (`node scripts/migrate.mjs`). Create a Hyperdrive config for the
   branch, query caching OFF, AFTER the final phase-a run (each
   phase-a run rotates the connector password and stales an earlier
   Hyperdrive config).
4. **Auth + settings + queues:** create the D1 auth database
   (`learn-mcp-step-21-auth[-staging]`, auth migrations 0000 + 0001),
   the KV settings namespace, and the price-import queue + DLQ; fill
   the IDs into `wrangler.jsonc` (staging/prod TODOs).
5. **Deploy:** `npm run deploy -- --env staging`, then run the live
   `/mcp` verify (TEST-PLAN.md staging run) and confirm GET `/` 200
   and unauthenticated POST `/mcp` 401.
6. **Connect the client:** add the staging `/mcp` URL as a custom MCP
   server in Claude and in ChatGPT; the client signs up, creates their
   company, and invites staff (staff role: check stock only; manager
   role: approve orders, change prices, adjust stock).
7. **Seed + demo:** import the client's price list / stock count via
   `bulk_import_price_list` (CSV), run the weekly reorder review once
   by hand, then do the live demo (CLIENT.md §4) and the 5 acceptance
   tests (CLIENT.md §5) with the client present.

## Known limits + fallbacks

- **Neon branch expiry — HAPPENED Dec 8, 2026, REBUILT AND LIVE AGAIN
  Dec 9:** the old `step-21-capstone` branch auto-deleted **Dec 8
  13:59 PKT** and the staging database died with it (proven by the Dec
  8 ~18:50 probe above). A NEW branch with the same name was created
  Dec 8 18:50:21 PKT (ID `br-square-flower-bd1cqupo`, parent
  `step-11`) with auto-delete set to **Never**, so it will not expire
  again. The rebuild (migrations 000–015 + 017–020, reseed, Hyperdrive
  re-sync, redeploy, full live re-verify 81/0) completed Dec 8
  ~19:25 PKT, and staging has since been fixed twice (elicitation
  Dec 8 ~20:07, UUID-in-text Dec 9 ~01:16) and fully re-verified
  Dec 9 ~01:46 PKT (phase-a 174/0/7, live verify 91/0/0, audit log
  16 rows, deployed version `d75444c6-c9d7-4d59-ac33-5cb762f58387`).
  The project is now at its Neon branch limit (10/10) — a future
  branch needs an old one removed or a plan upgrade. Do NOT demo
  against a dead branch.
- **Phase-a rotates the connector password — Hyperdrive must be
  re-synced in place after every phase-a run** (same config id,
  fresh connector password, `wrangler hyperdrive update`). The
  phase-a password itself is not recoverable after the script exits,
  so set a fresh one for Hyperdrive (see
  `operator/hyperdrive-step21.sh`, which documents this). Do NOT
  re-run phase-a after the re-sync, and do NOT delete + recreate the
  Hyperdrive config (the account is at its 10-config limit and
  `wrangler.jsonc` references the id).
- **Prod deploy — BLOCKED (not approved):** no prod Neon branch, no
  CI production gate (fork has no `production` environment / required
  reviewers), no Carlo manual approval, and D1 is at 10/10 (creating
  `learn-mcp-step-21-auth` needs deleting the next-oldest D1,
  `learn-mcp-step-15-auth`, exported first). Staging only.
- **Eval parts (b) + (c) need keys:** the Claude choice-only eval
  needs Carlo's Anthropic key; the live read-only run needs a staging
  MCP token. Both SKIP without them — the manual eval pass in
  TEST-PLAN.md is then required before any approval.
- **Real-model retrieval eval:** the supplier-terms retrieval eval
  with the real bge-m3 model needs `WORKERS_AI_API_TOKEN` (parent
  only); the test-embedder run is 12/12.
- **No canary rollout:** on the free plan a deploy replaces the
  Worker version for all clients at once. "Gradual" means staging
  first, prod only after the eval gate + manual approval.
- **Rollback does NOT roll back Neon or D1.** Migrations 017–020 are
  additive, so rolling the Worker back is safe with the new schema.
- **ChatGPT client support:** the Events extension is not used in
  step 21 (removed in M1); the Tasks extension is not used either.
  Widgets use standard MCP Apps APIs only (`@modelcontextprotocol/ext-apps`).
- **Stripe is not used:** Inventory is invoiced monthly, not
  self-serve — there is no checkout, no webhook, no Stripe secret.

## Demo video (≤3 min)

- **Playable links (Google Drive, anyone with the link, no sign-in):**
  - Demo video (1:40): https://drive.google.com/file/d/1gkk8jwdI8xSPHjn7q3g_zPipcUp5o3AX/view?usp=drivesdk
  - Full walkthrough (2:57): https://drive.google.com/file/d/1veQkGG9oBNUWUf8a_Gh3qVvA92whp_Ld/view?usp=drivesdk
  - Narration in both is the generic synthetic PLACEHOLDER voice, not
    Carlo's voice. Carlo records his own voice only if Sir asks.
- **Script:** `demo/DEMO-VIDEO-SCRIPT.md` — stock check → low-stock
  reorder → PO approval → delivery recorded, with timestamps and the
  exact plain-words prompts. The four beats were already proven live
  on Dec 7 (live verify 81/0), and again in the real clients on
  Dec 9 (Claude + ChatGPT, PO approved + sent, stock 5/5/4 = 14 —
  see the verification table).
- **Video link:** the **complete walkthrough recording** is done (Dec 8,
  2:57, 1280×720): `~/workspace/hackathon-mcp/step-21-placeholders/step-21-full-walkthrough-PLACEHOLDER.mp4`
  — home page, sign-up/sign-in, OAuth consent, token, all 41 tools
  exercised live (supplier, products, stock movements, stock levels,
  widgets, summary, low stock, PO draft + lifecycle, supplier-terms
  search, CSV import, weekly-reorder skill, tenant isolation), with
  timestamps and honest notes in
  `~/workspace/hackathon-mcp/step-21-placeholders/VIDEO-NOTES.md`.
  Narration is the generic synthetic placeholder voice ("Aria") — Carlo
  records his own voice only if Sir asks (Dec 9 ~22:35 PKT order) and
  replaces it then.
- **The ≤3-minute final demo video (edited, per the script) is DONE
  Dec 9:** `demo/demo-video-PLACEHOLDER.mp4` — 1:40 (100.4s),
  1280×720, h264 + AAC, ~2.1 MB. It is an honest narrated slideshow
  of the real Dec 9 client demo: title card → server home (Beat 0)
  → stock check (Beat 1, 3 sofas) → low stock (Beat 2) → PO draft
  (Beat 3a, PO-20261208-0001, 2 sofas, Rs. 170,000) → **STATUS CARD**
  for Beat 3b (approve/send — no screenshot exists, so it is a
  clearly-labelled card, not a faked screenshot) → delivery (Beat 4,
  stock 3 → 5) → KPI close (3 SKUs, 1 low, 1 open PO, 14 total) →
  end card. Narration is the Roman Urdu placeholder track (1:33,
  generic synthetic "Helio", delayed 3s behind the title card). The
  browser has no screen-recording tool, so this is honestly a
  narrated walkthrough of real screenshots, not a screen recording.
  Claude pages 1–4 (setup + product-ID troubleshooting) and page 7
  (the Beat 3b approve/send FAILURE from the Dec 9 run, before the
  UUID fix) were deliberately NOT used — page 7 would show the
  opposite of what happened. ChatGPT's blank pages were NOT used.
  The full walkthrough (2:57) was NOT reused or copied. Title and
  end cards state the narration is PLACEHOLDER / generic synthetic
  voice, not Carlo's voice. (The end card's "Carlo records his own
  voice on Dec 10" wording predates the Dec 9 ~22:35 PKT order making
  his recording conditional on Sir's feedback — the video itself is
  unchanged and verified.)
- **Placeholder narration (rehearsal only) — Roman Urdu, primary:**
  `~/workspace/hackathon-mcp/step-21-placeholders/demo-narration-roman-urdu-PLACEHOLDER.mp3`
  (1:33, 246 words, generic synthetic voice "Helio" —
  `avocado_v2:MAI_03`, rendered Dec 8, 2026 from
  `demo-narration-roman-urdu.txt`). Rehearsal only — Carlo records
  his own voice only if Sir asks (Dec 9 ~22:35 PKT order) and replaces
  it then. Nothing with a generated voice is submitted as final.
- **Placeholder narration (rehearsal only) — English, alternate:**
  `~/workspace/hackathon-mcp/step-21-placeholders/demo-narration-PLACEHOLDER.mp3`
  (1:21, generic synthetic voice "Aria"). A condensed rehearsal read
  of the same beats; its exact spoken wording was not re-verified
  against the script text. Same replacement rule as above.

## Study book

- **Live book:** https://ibrahim-tayyab.github.io/stockroom-mcp-book/ — the
  complete study/learning book for this project: every step explained
  in plain words, Stockroom capstone details, PKR 14,000–28,000/month
  pricing, all live server URLs, proofs, and the full issues register.
  Source lives in this repo under `book/` (67 files).

## Monthly price (SETTLED — approved by the owner Dec 8, 2026)

**Settled: $49–$99/month flat, invoiced** (not self-serve, no Stripe).
In PKR roughly **PKR 14,000–28,000/month** at ~280 PKR/USD — the rate
moves, so the PKR figure is set when the price is agreed. One-time
build + handover fee: to be agreed with the owner. **The owner
approved this price Dec 8, 2026** (CLIENT.md §3).

Reasoning (DESIGN.md §8, verified Dec 6 from official docs): one
Inventory deployment for one small distributor fits entirely inside
the Cloudflare + Neon free tiers at the expected volume (a few hundred
tool calls/day, a few thousand stock movements/month, <1 GB data) —
Cloudflare Workers Free 100k requests/day, Neon Free 100 CU-hours/month
+ 1 GB storage, Workers AI bge-m3 free daily allowance. The marginal
running cost is effectively **$0/month**. The price is therefore for
the **work** (build, handover, support, small changes, the weekly
reorder review) — not the hosting. If the client grows past the free
tiers, the price is revisited with the real Cloudflare/Neon bill as
the basis.

## Sell the work (required reading)

After reading *Sell the work, not the software* and the three pages
after it (Panaversity, agentfactory.panaversity.org): a software
company sells a tool and the customer still does the work; an AI-native
services company does the work itself with AI Workers it builds and
runs, and sells the finished result — priced per deliverable or as a
managed monthly service, competing for the customer's operations and
payroll budget, not their software budget.

**The service to sell first is the weekly reorder review as a
done-for-you service.** Stockroom runs the reorder check for the client
every week — what is low, what to order, in what quantity, from which
supplier — and sends the proposed purchase orders for the manager's
approval. The client never runs out of a selling item and never
over-orders dead stock, and never touches a spreadsheet. Sell it to
small distributors and retailers (furniture, building materials,
auto parts — any shop with 50–500 SKUs and 2–3 suppliers), priced **per
order reviewed / per stockout avoided** — a flat monthly retainer in the
$49–$99 range to start, with a per-order fee once the volume grows —
not per seat, not per user. The software (the MCP server, the widgets,
the skill) is the engine; the review is the product. The same Workers
are reused across clients, so each new client costs almost nothing to
serve — that is the margin.

## Screenshots

- `claude.png` — **DONE Dec 9.** `claude-dec9-page-9.png` (KPI close:
  3 SKUs, 1 low, 1 open PO, 14 total — the completed demo state),
  935×1210, from the real Dec 9 Claude thread. Additional Claude
  screens in the same folder: `claude-stock-check.png` (page 5,
  Beats 1–2), `claude-po-draft.png` (page 6, Beat 3a),
  `claude-delivery.png` (page 8, Beat 4), `server-home.png`
  (server home, Beat 0). The full set of 9 Claude pages + server
  home + 2 ChatGPT pages is in `screenshots-dec9/`.
- `chatgpt.png` — **DONE Dec 11 (recovered from reuse).** A real
  ChatGPT screenshot was found in the saved Dec 8 21:45 UTC thread
  (`browser-task:49fa69ab…`, 11 pages, 9 non-empty answers):
  "ChatGPT said: Stockroom inventory report" with a rendered widget
  card (Three-Seater Sofa, 5 units, Low stock; SKU SOFA-3S, on hand
  5, reorder 5, sale price 85,000) — page 1 converted to
  `chatgpt.png` (1275×1650, viewed and verified Dec 11). The earlier
  Dec 9 ChatGPT pages (`chatgpt-dec9-page-1.png`, `page-2.png`) are
  BLANK — the PDF export shows "ChatGPT said:" labels but no answer
  text — so they must NOT be presented as `chatgpt.png`. Re-verified
  by direct viewing Dec 9 ~02:05 PKT: both pages confirmed blank.
  The Dec 9 re-run's approve/send has no image file (the browser cannot write
  PNGs and its PDF reference did not land in the workspace); its
  evidence is the exact answer text (in the verification table
  above) + the retained threads. Do NOT fabricate a ChatGPT
  screenshot. The ChatGPT demo is proven by exact answer text that
  matches Claude's live verification (5 sofas, PO approved + sent,
  KPI 3/1/1/14), and the demo video's end card states the KPI was
  verified in Claude and ChatGPT.

## Defence #6 (≤10 min, Carlo's voice)

- **Talking points (rehearsal outline, not a script):**
  `defence/DEFENCE-TALKING-POINTS.md` — the four SUBMITTING.md §10
  points: it works; one tool end to end (`approve_purchase_order`);
  one tenant-isolation decision (company from the token, never from
  tool input); one change made (removing step 20's billing/Stripe).
  Talk, don't read — a script read aloud doesn't count as a defence.
- **Recording link:** [NOT RECORDED YET — Carlo records his own voice
  only if Sir asks (Dec 9 ~22:35 PKT order) and replaces the placeholder
  then. Do not fill this in until it exists.]
- **Placeholder narration (rehearsal only) — Roman Urdu, primary:**
  `~/workspace/hackathon-mcp/defence-scripts/audio/defence-06-roman-urdu-reference-helio-PLACEHOLDER.mp3`
  (4:39, generic synthetic voice "Helio" — `avocado_v2:MAI_03`,
  rendered Dec 7, 2026 from
  `~/workspace/hackathon-mcp/defence-scripts/defence-06-roman-urdu.txt`).
  Rehearsal only — NEVER a clone of Carlo's voice, never submitted as
  the defence. Carlo records his own voice only if Sir asks (Dec 9
  ~22:35 PKT order) and replaces it then.
- **Placeholder narration (rehearsal only) — English, alternate:**
  `~/workspace/hackathon-mcp/step-21-placeholders/defence-narration-PLACEHOLDER.mp3`
  (1:55, generic synthetic voice "Aria"). Same replacement rule.
- **Placeholder voice tracks for ALL defences (rehearsal only):**
  every defence has a Roman Urdu placeholder track in the same
  generic synthetic voice ("Helio", `avocado_v2:MAI_03`) — verified
  Dec 8, 2026: each file decodes fully, and its duration matches its
  script at a normal speaking rate (see
  `~/workspace/hackathon-mcp/defence-scripts/`). None of these is
  Carlo's voice — his own saved voice is a different voice ID
  (`avocado_v2:qvd_04911`); these tracks do not sound like him.
  **All are PLACEHOLDER — Carlo records his own voice only if Sir asks
  (Dec 9 ~22:35 PKT order) and replaces every one then; the placeholder
  version is the shippable version.**
  | Defence | Step | Limit | Roman Urdu placeholder track | Length |
  |---|---|---|---|---|
  | #1 | 04 | ≤5 min | `defence-scripts/audio/defence-01-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 2:42 |
  | #2 | 08 | ≤5 min | `defence-scripts/audio/defence-02-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 3:04 |
  | #3 | 10 | ≤5 min | `defence-scripts/audio/defence-03-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 2:49 |
  | #4 | 15 | ≤5 min | `defence-scripts/audio/defence-04-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 2:53 |
  | #5 | 18 | ≤5 min | `defence-scripts/audio/defence-05-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 3:01 |
  | #6 | 21 | ≤10 min | `defence-scripts/audio/defence-06-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 4:39 |
  | Interview rehearsal | — | — | `defence-scripts/audio/interview-roman-urdu-reference-helio-PLACEHOLDER.mp3` | 5:17 |
  | Demo narration | 21 | ≤3 min | `step-21-placeholders/demo-narration-roman-urdu-PLACEHOLDER.mp3` | 1:33 |
  | Walkthrough narration | 21 | — | `step-21-placeholders/step-21-full-walkthrough-narration-PLACEHOLDER.mp3` (English, "Aria") | 2:57 |
  English reference versions of the same scripts exist in the same
  folder (`defence-0X-reference-helio-PLACEHOLDER.mp3`,
  `defence-0X-stepNN-PLACEHOLDER.mp3`, `interview-reference-helio-PLACEHOLDER.mp3`) —
  same voice, same replacement rule. The Urdu narration text for the
  walkthrough is saved as text at
  `~/workspace/hackathon-mcp/walkthrough/narration-ur.txt` (the TTS
  engine does not support Urdu script, so the recorded walkthrough
  narration is English; Carlo can record it in Urdu if Sir asks for
  his own voice).

## Acceptance tests + client validation — DONE Dec 9, 2026 (5/5 PASSED)

CLIENT.md is **APPROVED** (Dec 8, 2026 — interview answers and price,
re-confirmed Dec 9 ~02:04 PKT). The 5 acceptance tests (CLIENT.md §5)
were **run live Dec 9, 2026 ~22:36–22:40 PKT by Muse, on Carlo's
explicit instruction (Dec 9 ~22:34 PKT: do not wait for Dec 10/12 —
run the live demo and all 5 acceptance tests on your own)**. All 5
PASSED, against the live staging server, with fresh throwaway accounts
and fresh data. Carlo did not try them himself live; he may re-try each
one later. Full audit log:
`~/workspace/hackathon-mcp/step-21-placeholders/acceptance-tests-dec9.log`
(runner scripts kept at `~/workspace/hackathon-mcp/walkthrough/acceptance-dec9.cjs`
and `acceptance-dec9-test5.cjs`).

| # | Acceptance test (client's words) | Result |
|---|---|---|
| 1 | "I ask how many 3-seater sofas we have ready and I see the number right away, without opening a register or calling anyone." | **PASSED** — `get_stock_level` on SOFA-3S-001 returned 10 on hand (reorder at 3, status "ok", stock value 450,000). |
| 2 | "When something is running low, the app tells me and suggests what to order." | **PASSED** — `list_low_stock` returned 1 item: Table Lamp, 2 on hand vs reorder point 4, status "low", `suggestedQty: 4`. |
| 3 | "I can make a purchase order, approve it myself, and send it to the workshop without leaving the chat." | **PASSED** — PO `PO-20261209-0001` (10 × lamp @ 2,200) went draft → pending_approval → approved (owner, sealed elicitation confirmation) → sent, all via MCP tool calls. |
| 4 | "When a delivery arrives, I record it and the stock number goes up correctly." | **PASSED** — lamp stock before delivery 2; `receive_purchase_order` (qty 10) → PO `received`; lamp stock after 12 (2 + 10 exactly). |
| 5 | "My staff can check stock but they cannot approve an order or change a price — only I can." | **PASSED** — staff member CAN check stock (`get_stock_level` sofa → 10; `list_products` → all 3 products) but CANNOT approve (`approve_purchase_order` → "Forbidden: only company managers (admins) can approve purchase orders") and CANNOT change a price (`update_product` → "Forbidden…"; lamp price re-read by owner: still 4,900). |

**Overall: 5/5 PASSED.** The Dec 9 client-demo beats (run by the
assistant's browser in Claude + ChatGPT, not by Carlo) prove the product
works in both clients — they are separate evidence, not the acceptance
tests. The demo (§4) is DONE: run live Dec 9 by Muse on Carlo's
instruction; the owner reviews the results afterward. No client quote
is recorded anywhere — the owner was not present at the demo, and no
quote is invented.

## Commit + tag

- **Commit:** `5897fa719119e2e8d4c09ed2ecba54a6ec5637e4` (step-21
  capstone code). Follow-up commits after it (all local, Dec 8):
  `4c40f09` (record SHA + tag in NOTES.md), `0c5309a` (record
  walkthrough + placeholder narration), `1fe7464` (label placeholder
  voice tracks). HEAD was `1fe7464`; follow-up `2fb3e69` (record push
  of `9ec05df` in NOTES.md) is the current HEAD and is pushed
  (verified live via `git ls-remote`: staging/main `2fb3e69`).
- **Tag:** `step-21-done` → `5897fa7`. The tag IS pushed to the fork
  (verified Dec 8 via `git ls-remote --tags origin`).
- **Branch push — DONE Dec 9 ~02:02 PKT.** New commit `9ec05df`
  ("step-21: elicitation fallback + UUID-in-text fix, demo video +
  screenshots", 26 files) pushed to the fork's `staging/main` via
  `push_step.py` (GitHub API — plain `git push` cannot authenticate
  from this VM). Remote `staging/main` is now at
  `9ec05df4ee356d63418d955ccab7e263e1b4c27c` (verified live via
  `git ls-remote` + `git fetch`). No tag was created for this push
  (the `step-21-done` tag already points at `5897fa7`). Fork `main`
  is untouched at `2201172` (verified in the same push output).
  Follow-up commit `2fb3e69` recorded this push in NOTES.md and is
  also pushed; HEAD is now `2fb3e69` and remote `staging/main` is
  `2fb3e69` (verified live via `git ls-remote` Dec 9 ~02:05 PKT);
  the working tree is clean.
- **Fast-finish push — DONE Dec 9 ~02:10 PKT.** Commit `571f522`
  ("step-21: record Dec 9 re-confirmation (CLIENT.md + price range)
  and staging re-verify", NOTES.md only: Dec 9 "All all approved"
  re-confirmation, staging re-verified live Dec 9 ~02:06 PKT, header
  + screenshots + verification-table updates) pushed to the fork's
  `staging/main` via `push_step.py` (commit-only, no new tag).
  Remote `staging/main` is now at
  `571f522b209633fd1dafd7e959d0600118880a3c` (verified live via
  `git ls-remote`); tag `step-21-done` still points at `5897fa7`;
  fork `main` untouched at `2201172`. No force-push, no PR, no
  Google Form.
- **Finalization push — DONE Dec 9 ~22:44 PKT.** Commit `171c24b`
  ("step-21: record Dec 9 live demo + 5/5 acceptance tests, add
  CLIENT.md to the step folder", 4 files: NOTES.md, CLIENT.md — new
  in the step folder — and the two demo-script headers) pushed to the
  fork's `staging/main` via `push_step.py` (commit-only, no new tag).
  Remote `staging/main` is now at
  `171c24b7f0204243593737e766d1b2ac4d572769` (verified live via
  `git ls-remote`); tag `step-21-done` still points at `5897fa7`;
  fork `main` untouched at `2201172`. No force-push, no PR, no
  Google Form.
- **Live Claude demo — Dec 9 ~22:46–22:53 PKT (browser, Claude Free
  account "Demoo").** Ran the acceptance flow live in claude.ai with
  the staging MCP connected ("Stockroom Inventory",
  https://learn-mcp-step-21-staging.caruseibu.workers.dev/mcp):
  (a) sofa stock SOFA-3S 5 on hand, status low; (b) low-stock list,
  only SOFA-3S low, suggested order 3; (c) PO-20261209-0004 created
  (3 × SOFA-3S at 85,000, total 255,000), submitted, approved as
  manager, sent to Karachi Furniture Workshop; (d) PO-linked receive
  failed live (the receive tool needs the order line's own ID, which
  Stockroom does not expose to Claude), so the delivery was recorded
  as a direct purchase receipt — stock 5 → 8, no longer low. HONEST
  CAVEATS: the PO still shows "sent, 0/3 received" — the direct
  receipt is not linked to the order line, so do NOT record the same
  3 sofas against the PO again or stock double-counts; stock value
  for SOFA-3S still shows 0. (e) Staff refusal was NOT demonstrated
  inside Claude: the session is admin, Claude has no role-switch, and
  the Free plan then hit its message limit ("out of free messages
  until tomorrow at 3:40 AM"). Staff refusal IS proven at API level
  in the Dec 9 acceptance tests (test 5 PASS, real "Forbidden"
  errors). NO VIDEO: this browser has no screen-recording capability
  — the live record is an ordered screenshot sequence plus the full
  chat transcript (workspace:
  step-21-placeholders/live-demo-claude-dec9.pdf; demo chat
  https://claude.ai/chat/87547ef6-d896-48e5-a366-bde37bc85124). Say so
  clearly: screenshots + transcript, not video.
- **Live-demo push — DONE Dec 9 ~22:56 PKT.** Commit `e137c49`
  ("step-21: record Dec 9 live Claude demo (a)-(d) + honest caveats
  in NOTES.md", 1 file) pushed to the fork's `staging/main` via
  `push_step.py` (commit-only, no new tag). Remote `staging/main` is
  now at `e137c4924fe1787c29b4f02ddc3d850f586a70a0` (verified live via
  `git ls-remote`); tag `step-21-done` still points at `5897fa7`;
  fork `main` untouched at `2201172`. No force-push, no PR, no
  Google Form.
- **No force-push, no PR on `panaversity/learn-mcp`, no Google Form
  submission.** The form is submitted only after Carlo provides his
  main GitHub account and migrates/pushes the final verified codebase.

## Reflection

- What I learned: a capstone is mostly subtraction — the hardest calls
  were what to remove from the step-20 copy (billing, Stripe,
  Workflows, Events), not what to add.
- What was hard: the Neon/D1 free-tier walls (10/10 both) and the
  24-hour branch expiry — the whole M8 deploy had to land inside one
  window, and the branch dies again on Dec 8 before the demo.
- What I will learn next on my own: how the weekly reorder review
  behaves with a real client's messy data (duplicate SKUs, supplier
  name variants) — the Dec 12 demo is where that gets tested.
