# Step 21 — NOTES.md (Capstone: Stockroom Inventory)

> **Live staging server:** https://learn-mcp-step-21-staging.caruseibu.workers.dev/mcp
> (Worker `learn-mcp-step-21`, staging env, deployed version
> `79b1f79a-14f7-482f-869c-7a0237b842e8`, verified live Dec 7–8, 2026.)
>
> **Status: M0–M10 COMPLETE except the human-only items listed at the
> bottom.** The code is committed and tagged `step-21-done` (commit SHA
> recorded in the follow-up commit, same pattern as steps 19–20).
> Staging is live and verified. Nothing is deployed to prod, the Google
> Form is NOT submitted, and no PR was opened on `panaversity/learn-mcp`.

## What this is

Stockroom Inventory — the capstone product for the fictional client
**Stockroom** (a startup selling AI-native back-office software to small
distributors and retailers). It is the second Stockroom product: steps
01–20 built the sales assistant; step 21 builds inventory + purchasing
for the same tenants. The first real client for the capstone is
**UrbanNest Furniture** (fictional brand name for the owner's real
furniture distribution/retail business — see `CLIENT.md` in
`~/workspace/hackathon-mcp/step-21-prep/`, which stays a DRAFT until the
owner corrects and approves it).

The client problem, in the owner's words (CLIENT.md §2, draft): stock is
tracked by hand — a paper register, WhatsApp chats with the workshops,
and memory. Nobody else knows the full picture when the owner is out.
The product answers the same questions in a chat, from one ledger.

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
| Staging worker live check (M10) | Dec 8, 2026 ~10:32 PKT | GET `/` 200 with the step-21 banner; unauthenticated POST `/mcp` 401; deployed version confirmed `79b1f79a-14f7-482f-869c-7a0237b842e8` via `wrangler deployments list --env staging` |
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

- **Neon branch expiry — URGENT, Dec 8, 2026:** the
  `step-21-capstone` branch auto-deletes **Dec 8 13:59 PKT** (today).
  When it goes, the staging worker loses its database. Before the
  Dec 12 demo it must be recreated (parent step-11, same name) and
  migrations 000–015 + 017–020 reapplied; the staging Hyperdrive
  config then needs a fresh connector password (phase-a re-run) or a
  re-created Hyperdrive config. Do NOT demo against a dead branch.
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

- **Script:** `demo/DEMO-VIDEO-SCRIPT.md` — stock check → low-stock
  reorder → PO approval → delivery recorded, with timestamps and the
  exact plain-words prompts. The four beats were already proven live
  on Dec 7 (live verify 81/0).
- **Video link:** the **complete walkthrough recording** is done (Dec 8,
  2:57, 1280×720): `~/workspace/hackathon-mcp/step-21-placeholders/step-21-full-walkthrough-PLACEHOLDER.mp4`
  — home page, sign-up/sign-in, OAuth consent, token, all 41 tools
  exercised live (supplier, products, stock movements, stock levels,
  widgets, summary, low stock, PO draft + lifecycle, supplier-terms
  search, CSV import, weekly-reorder skill, tenant isolation), with
  timestamps and honest notes in
  `~/workspace/hackathon-mcp/step-21-placeholders/VIDEO-NOTES.md`.
  Narration is the generic synthetic placeholder voice ("Aria") — Carlo
  records his own voice on Dec 10 and replaces it.
- **The ≤3-minute final demo video (edited, per the script) is still
  open for Dec 10** — this full walkthrough covers the same ground but
  is the complete recording, not the edited final. Do not present this
  walkthrough as the final demo video.
- **Placeholder narration (rehearsal only) — Roman Urdu, primary:**
  `~/workspace/hackathon-mcp/step-21-placeholders/demo-narration-roman-urdu-PLACEHOLDER.mp3`
  (1:33, 246 words, generic synthetic voice "Helio" —
  `avocado_v2:MAI_03`, rendered Dec 8, 2026 from
  `demo-narration-roman-urdu.txt`). Rehearsal only — Carlo records
  his own voice on Dec 10 and replaces it. Nothing with a generated
  voice is submitted.
- **Placeholder narration (rehearsal only) — English, alternate:**
  `~/workspace/hackathon-mcp/step-21-placeholders/demo-narration-PLACEHOLDER.mp3`
  (1:21, generic synthetic voice "Aria"). A condensed rehearsal read
  of the same beats; its exact spoken wording was not re-verified
  against the script text. Same replacement rule as above.

## Monthly price (PROPOSAL — not fixed)

**Proposed: $49–$99/month flat, invoiced** (not self-serve, no Stripe).
In PKR roughly **PKR 14,000–28,000/month** at ~280 PKR/USD — the rate
moves, so the PKR figure is set when the price is agreed. One-time
build + handover fee: to be agreed with the owner. **The owner + the
client decide the number — it is NOT fixed here** (CLIENT.md §3,
DESIGN.md §8).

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

- `claude.png` / `chatgpt.png` — [NOT TAKEN YET. They need live
  Claude/ChatGPT sessions (parent browser tasks), ≥3 different screens
  in both clients. Do not fabricate them.]

## Defence #6 (≤10 min, Carlo's voice)

- **Talking points (rehearsal outline, not a script):**
  `defence/DEFENCE-TALKING-POINTS.md` — the four SUBMITTING.md §10
  points: it works; one tool end to end (`approve_purchase_order`);
  one tenant-isolation decision (company from the token, never from
  tool input); one change made (removing step 20's billing/Stripe).
  Talk, don't read — a script read aloud doesn't count as a defence.
- **Recording link:** [NOT RECORDED YET — Carlo records his own voice
  on Dec 10 and replaces the placeholder. Do not fill this in until it
  exists.]
- **Placeholder narration (rehearsal only) — Roman Urdu, primary:**
  `~/workspace/hackathon-mcp/defence-scripts/audio/defence-06-roman-urdu-reference-helio-PLACEHOLDER.mp3`
  (4:39, generic synthetic voice "Helio" — `avocado_v2:MAI_03`,
  rendered Dec 7, 2026 from
  `~/workspace/hackathon-mcp/defence-scripts/defence-06-roman-urdu.txt`).
  Rehearsal only — NEVER a clone of Carlo's voice, never submitted as
  the defence. Carlo records his own voice on Dec 10 and replaces it.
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
  **All are PLACEHOLDER — Carlo records his own voice on Dec 10 and
  replaces every one before anything is submitted.**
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
  narration is English; Carlo can record it in Urdu on Dec 10).

## Acceptance tests + client validation — NOT DONE (human-only)

CLIENT.md stays a DRAFT. The 5 acceptance tests (CLIENT.md §5) are
**NOT YET TESTED** — the live demo is Dec 12, 2026, and the tests are
marked passed/failed only after the owner tries each one live. No test
is marked passed here, no client quote is recorded here, and no demo
feedback exists yet. The demo (§4) and the price decision are the two
remaining M9–M10 human items, with the defence recording and the
screenshots.

## Commit + tag

- **Commit:** `5897fa719119e2e8d4c09ed2ecba54a6ec5637e4` (pushed Dec 8,
  2026; this SHA recorded in the follow-up commit, same pattern as
  steps 19–20)
- **Tag:** `step-21-done`
- **Branch:** `staging/main` on the staging fork
  (`jackkaha/learn-mcp`); fork `main` untouched at `2201172`.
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
