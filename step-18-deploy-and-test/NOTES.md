# Step 18: Deploy & Test (Production) — NOTES

> **Live /mcp URL:** https://learn-mcp-step-18-staging.caruseibu.workers.dev/mcp

> Stockroom's ask: Stockroom is going live with paying customers. It
> needs staging and production, safe releases with a rollback, and
> proof that everything works in each AI app its customers use.

**STATUS: IN PROGRESS — local build done (copy + envs + CI + test
plan + release checklist). Live work NOT started: Neon branches, D1
deletions, Hyperdrive configs, deploys, eval gate, practice rollback
and the cross-client walk-through all wait on the parent (see
Blockers). Do not commit/tag/push this step before the live
verification.**

## What was built (local)

- Copy of step 17 per AGENTS.md "Copying a step": only source +
  config files; skipped the upstream README.md (kept), NOTES.md,
  node_modules, .wrangler, dist, .dev.vars, .d1-backups. Renamed
  step-17 → step-18 everywhere (Worker `learn-mcp-step-18`,
  package/server name, `BETTER_AUTH_URL`, queue/workflow names, D1/KV
  names). Local dev port 8804 (step 17 used 8803).
  `compatibility_date` 2026-12-05 (UTC day of creation).
- No new migration: step 18 is config, not schema. Migrations
  000–015 inherited from step 17. If a migration 016 ever appears,
  justify it here first.
- `wrangler.jsonc`: three environments.
  - dev (top level only — there is deliberately NO named "dev" env):
    local only, `wrangler dev --local`, local-only D1/KV placeholder
    IDs that must never be created remotely. No Hyperdrive binding —
    local runs use the NEON_URL fallback (dev Neon branch).
  - wrangler-types lesson (found the hard way, Dec 6 ~03:10 PKT):
    `wrangler types` unions the env interfaces, so a binding missing
    from ANY env becomes optional in the base `Env` and the typecheck
    fails (92 errors at first: every `env.DB` / `env.SETTINGS` /
    DO / Workflow use). Fixes applied: no named dev env, and the
    `ai` / `durable_objects` / `migrations` / `workflows` blocks are
    repeated identically in staging + production. `HYPERDRIVE` stays
    optional in the base Env by design (only staging/prod bind it);
    the code already reads it through an optional cast in
    `src/neon.ts`, so that one is fine. Do NOT "fix" this by adding
    a named dev env back.
  - `.dev.vars` created locally from `.dev.vars.example` with fresh
    generated secrets (git-ignored, never committed). The NEON_URL
    line was DELETED from it (step-17 lesson: a placeholder
    connection string crashes tier resolution; the real URL is
    passed as a shell env var for tests/phase-a). Without `.dev.vars`
    the offline suite failed 43 tests; with it, it passes (below).
  - staging: Worker `learn-mcp-step-18-staging`, D1
    `learn-mcp-step-18-auth-staging`, KV
    `learn-mcp-step-18-settings-staging`, Hyperdrive for Neon branch
    `step-18`, staging queues, live URL
    `https://learn-mcp-step-18-staging.caruseibu.workers.dev`.
  - production: Worker `learn-mcp-step-18`, D1
    `learn-mcp-step-18-auth`, KV `learn-mcp-step-18-settings`,
    Hyperdrive for Neon branch `step-18-prod`, prod queues, live URL
    `https://learn-mcp-step-18.caruseibu.workers.dev`.
  - All staging/prod resource IDs are TODO placeholders — they do
    not exist yet. Step 17's D1/KV/Hyperdrive IDs were removed, never
    reused.
- CI (`.github/workflows/ci.yml`, repo root): step-18 test job
  (typecheck + offline tests + keyless evals + architecture check +
  wrangler config parse check), `deploy-staging` (auto on push),
  `eval-gate-staging` (automated eval vs staging; blocks prod if the
  pass rate drops), `deploy-prod` (manual approval via GitHub
  Environment `production`). Secrets needed in the fork's Settings →
  Secrets and variables → Actions: `CLOUDFLARE_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID`, optional `ANTHROPIC_API_KEY`,
  `MCP_ACCESS_TOKEN`. The fork owner must enable required reviewers
  on the `production` environment, or the gate does not wait —
  fallback: approval in chat before any hand-run prod deploy.
- `TEST-PLAN.md`: cross-client checklist for all 29 tools + 4
  widgets + tenancy, in claude.ai, Claude Desktop and ChatGPT, with
  the client-difference notes (Tasks blank everywhere, Events
  webhook-only in ChatGPT).
- `RELEASE.md`: versioning, changelog, release flow, gradual
  rollout (honest: no canary on the free plan), rollback procedure
  and the practice-rollback record.
- `package.json`: `deploy:dev`, `deploy:staging`, `deploy:prod`,
  `dev:local` scripts added; description corrected to step 18.

## Live

- Worker: not deployed yet.
  - staging: — (TODO)
  - prod: — (TODO)
- `/mcp` verify: not run yet.
- Commit / tag: not committed yet (never before live verification).
  - Commit: —
  - Tag: `step-18-done`
  - Fork main stays at `2201172`.

## Live work — Cloudflare prep (Dec 6 ~03:05 PKT)

- Token verified: id `e6f47d7a…`, status active.
- Inventory BEFORE: D1 10/10 (`learn-mcp-step-08-auth` …
  `learn-mcp-step-17-auth`; step-06/07-auth already deleted in
  earlier steps); Hyperdrive 10/10 (step-06, 07, 07-enterprise, 08,
  09, 10, 11, 12, 13, 17); KV 11 (step-07–step-17 settings);
  Queues 18 (step-12–step-17); Workers 12 live (step-06–step-17).
  (`wrangler workers list` is not a wrangler command — Workers were
  listed via the Cloudflare API scripts endpoint instead.)
- D1 exports BEFORE delete, saved OUTSIDE the repo at
  `~/workspace/hackathon-mcp/d1-backups/` (never commit — they hold
  users' emails): `learn-mcp-step-08-auth.sql` (33,846 bytes),
  `learn-mcp-step-09-auth.sql` (34,002 bytes); both verified valid
  SQL (CREATE TABLE + 64 INSERTs each).
- Deleted D1s: `learn-mcp-step-08-auth`
  (`b51029d2-1901-4577-8a7b-7da70945523f`) and
  `learn-mcp-step-09-auth` (`304c739f-4cdb-40c2-854a-f6d5e91594fc`).
  D1 verified 8/10 after the deletions, back to 10/10 after the
  step-18 creates below.
- New D1s: `learn-mcp-step-18-auth-staging`
  `9da11ec7-4506-4b64-a7dd-3b80051e805c`;
  `learn-mcp-step-18-auth` `d474f244-0b56-4523-8397-7c8d5e0f9e0e`.
- New KV: `learn-mcp-step-18-settings-staging`
  `fe3020d1ad3e4973aacef506e15b90bb`;
  `learn-mcp-step-18-settings` `88ea8a04f16b4cfaa89efedc45af39ec`.
- New queues (8, all verified in `wrangler queues list`):
  staging `learn-mcp-step-18-order-imports-staging`
  (`afb8145638394091ae14992d8d4e8266`),
  `…-staging-dlq` (`d9705b7cc7ed431c906820372d1ffae3`),
  `learn-mcp-step-18-events-staging`
  (`91255f01c67d449187b749a755b920b4`),
  `…-staging-dlq` (`0c41f5964395485fa2ac0523de9e707b`); prod
  `learn-mcp-step-18-order-imports` (`987a12f07bc74d24826182b5143df9a2`),
  `…-dlq` (`5625b3d30fb34fd49d38f8eb57cc7980`),
  `learn-mcp-step-18-events` (`7bd8d8f632194ee4a24b0f14d95e26d3`),
  `…-dlq` (`317e638dda60445ba36d5086a6c93e98`). (0 producers /
  0 consumers on all 8 until first deploy.)
- `wrangler.jsonc`: the 4 D1/KV IDs above filled into the staging +
  production env blocks; Hyperdrive IDs left as
  `TODO-STAGING/PROD-HYPERDRIVE-ID` (created AFTER the final
  phase-a run). Nothing else touched; no step-17 IDs reused.
  `wrangler deploy --dry-run` passes for BOTH envs — D1, KV and
  queue bindings resolve. No deploy done.
- Still to do (parent): Neon branches `step-18` / `step-18-prod`;
  delete the step-17 Hyperdrive config first (Hyperdrive is at
  10/10) then create the step-18 configs after the final phase-a;
  secrets per env; D1 migrations `--remote`; deploys; eval gate;
  practice rollback; cross-client walk-through. Nothing committed,
  tagged or pushed.

## Decisions (open — parent/Carlo, do not guess)

- Q1 Custom domain: ANSWERED by live check (Dec 6 ~03:05 PKT) —
  `GET /client/v4/zones` returns 200 with **0 zones**: this
  Cloudflare account owns no domain. So the `workers.dev` fallback
  is the decision unless Carlo supplies (or buys) a domain + DNS.
  Never invent a domain. (DESIGN.md Q1.)
- Q2 Cloudflare token scopes: Zone:Read VERIFIED (the zones call
  above returned 200). Workers Routes:Edit is untestable without a
  zone and moot until a domain exists — no route can be created for
  a zone that does not exist. If Carlo supplies a domain later,
  re-verify Routes:Edit then. Token itself verified active, id
  e6f47d7ad275556a3d544d4c3b4a1d9c. (DESIGN.md Q2.)
- Q3 CI approval gate: GitHub Environments protection rules on the
  fork — parent may need to enable required reviewers on
  `production`. Fallback recorded above. (DESIGN.md Q3.)
- Q4 Eval gate: automated (Anthropic API key as a CI secret) or $0
  manual pass? Record the decision here when made. (DESIGN.md Q4.)
- Neon branch base: step-18 (+ step-18-prod) are created from
  **step-11**, the established pattern steps 12–17 used (migrations
  000–009 inherited, 010–015 applied per step). DESIGN.md says
  "from step-17" — that contradicts the pattern; the builder follows
  step-11 unless the parent says otherwise. Flagged, not silently
  changed.
- Dev D1: local-only (see wrangler.jsonc). A third remote dev D1
  would need a further deletion decision — parent call, do not take
  step-06-auth (oldest graded DB) without one.

## Blockers (parent — live work)

- Neon branches `step-18` (staging) + `step-18-prod` (prod) from
  step-11, via the Neon console (parent browser task). Before
  creating them, recount branches live — with step-16-dev /
  step-17-dev live, the real count is higher than PLAN §2's table;
  delete the just-completed step-17 leaf branch first (deletable),
  keep main/dev/step-11/current. NEON_URLs as env vars only, never
  in a file or git.
- D1: export + delete `learn-mcp-step-08-auth` AND
  `learn-mcp-step-09-auth` first (D1 is at 10/10; step 18 needs two
  DBs). Export first, SQL kept OUTSIDE the repo (holds users'
  emails), location recorded here when done. Only after steps 08/09
  are committed + tagged + screenshots in fork.
- Hyperdrive: delete the step-17 config first (free limit 10),
  create the step-18 staging + prod configs AFTER the final phase-a
  run (each phase-a run rotates the connector password and stales an
  earlier config — step-16/17 lesson). Caching OFF.
- Secrets per env via `wrangler secret put --env <name>` (fresh
  BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY per env, piped, never
  printed). D1 auth migrations applied `--remote` per env.
- Practice rollback on staging (RELEASE.md) + cross-client
  walk-through (TEST-PLAN.md, parent browser tasks).

## Pending Carlo (human-only)

- Manual eval pass in claude.ai / Claude Desktop / ChatGPT
  (TEST-PLAN.md) + the Claude choice-only eval (needs an Anthropic
  API key, or it waits for the manual pass).
- Custom-domain decision (Q1) + DNS if an owned domain is used.
- Manual approval gate: approve the prod deploy in GitHub (or chat).
- Step 18 defence #5 (≤5 min) — Carlo's voice, human-only, not
  written here. Placeholder voice (rehearsal only):
  `~/workspace/hackathon-mcp/defence-scripts/audio/defence-05-roman-urdu-reference-helio-PLACEHOLDER.mp3`
  (3:01, Roman Urdu, generic synthetic voice "Helio" —
  `avocado_v2:MAI_03`, rendered Dec 7, 2026 from
  `~/workspace/hackathon-mcp/defence-scripts/defence-05-roman-urdu.txt`).
  PLACEHOLDER — Carlo records his own voice on Dec 10 and replaces it.
  Never a clone of Carlo's voice, never submitted as the defence.
- Step 18 screenshots: `claude.png` / `chatgpt.png` in the step
  folder (parent browser tasks).

## Live verification (Dec 6 ~03:40–04:10 PKT, staging only)

- Neon `step-18` branch br-billowing-waterfall-bdo7cjtf (from
  step-11; step-17 leaf deleted first, branches back to 10/10).
  `npm run db:migrate`: 000–009 skipped (inherited from step-11),
  **010–015 applied**.
- Phase A (`operator/phase-a-step18.sh`): **200 passed / 13 skipped /
  0 failed (213, 15 files)**; retrieval eval **12/12** (10 answered,
  2 correct abstentions, mean top-1 similarity 0.69, threshold 0.55).
  Phase A rotated the connector password, as designed.
- Hyperdrive (10/10 before): step-17 config deleted, staging config
  created AFTER the final phase-a run, caching OFF:
  `learn-mcp-step-18-staging` f7d44fc1eb03436691c92a05928b8057.
  Staging ID filled into wrangler.jsonc.
- Staging secrets: fresh BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY
  via `wrangler secret put --env staging` (piped, never printed).
  D1 auth migrations applied `--remote --env staging`: 0000 + 0001
  on learn-mcp-step-18-auth-staging (9da11ec7…).
- Staging deployed: version 073f925f-9c60-466e-a4f4-e62e2287f43e at
  https://learn-mcp-step-18-staging.caruseibu.workers.dev
  (first deploy e39df84f, redeployed after the banner fix below).
  Commit 508e2d3f0ac46358e5858cebb71d05ee1d313989, tag step-18-done,
  pushed to staging/main (fork main 2201172 untouched).
- Real bug found + fixed live: the deployed GET / banner still said
  "step 16 — security hardening" (src/index.ts:3313, stale since
  step 16 — the step-17→18 rename missed it). Fixed to step-18
  wording; staging redeployed after the fix.
- Live /mcp verify (throwaway script, deleted before commit):
  **51 passed / 0 failed**. GET / step-18; unauth 401; both
  discovery docs 200; Alice + Bob OAuth tokens (EdDSA at+jwt, 837
  chars); tools/list exactly 29; resources/list 6; Alice personal
  company admin, Bob org differs; demo seed 27 orders;
  describe_schema; monthly_revenue; list_orders 27;
  get_sales_summary 949900; threshold set 100,000 → 1x Standing
  Desk (42,000) order → threshold fires exactly once +
  order.created; report start → waiting_approval → wrong confirm
  word refused → sealed-token approve → published, totals 28 orders
  / 991900 matching Neon; Bob isolation (report not found,
  list_orders 0); draft add/view/clear (tampered state → -32602);
  settings EUR read back; invite_member; audit_log 7 rows Alice /
  0 Bob; subscribe + unsubscribe; list_recent_events shows the
  threshold + order events. Full log:
  `~/workspace/hackathon-mcp/live-verify-step18-staging.log`.
  Script-side fixes during the run (not product bugs): catalog
  products use `product_id` (not `id`); find_products needs a
  `description` argument; elicitation confirm word lives at
  `inputRequests.confirm.params.requestedSchema.properties.confirmWord`
  and is answered as `content: { confirmWord }`; audit_log checks
  use `WHERE org_id = $1` (set_config is_local does not survive
  across queries).
- Eval gate: `npm run evals` part (a) **30/30 prompts valid**;
  parts (b)/(c) SKIP (no keys — same as the local build; the live
  read-only run is covered by the 51/51 live verify). Retrieval
  eval 12/12 (above). Typecheck exit 0; architecture check PASS.
- Practice rollback on staging: DONE Dec 6 ~04:05 PKT — bad version
  172ddfce (broken list_orders description) deployed, confirmed via
  tools/list, `wrangler rollback --env staging` restored the good
  version (original description + step-18 GET / banner verified).
  Recorded in RELEASE.md. The bad edit was reverted in the tree
  before commit.
- Local `wrangler dev` server (port 8804) killed after use.

## PROD DEPLOY — BLOCKED, not done (three independent reasons)

1. **No `step-18-prod` Neon branch exists.** Neon is 10/10; the
   only freed slot went to step-18 itself, and no other leaf is
   deletable (step-18 is the leaf). A prod Hyperdrive config has no
   branch to point at. Prod must never share the step-18 branch.
2. **No CI production gate:** fork jackkaha/learn-mcp has 0 GitHub
   environments (no `production`, no required reviewers) and 0
   Actions secrets (no CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID).
3. **No Carlo manual approval for prod** — he was away until ~03:45
   PKT; fallback chat approval was not given.
   The `step-18-done` tag therefore means: staging verified + code
   pushed. Prod deploy is a separate, still-blocked step.

## Still pending (human-only / prod)

- Cross-client walk-through (TEST-PLAN.md) in claude.ai / ChatGPT —
  human-only; results go in TEST-PLAN.md. Manual eval pass +
  Claude choice-only eval (needs an Anthropic API key) also still
  open — see "Pending Carlo" above.
- Prod: migrate step-18-prod, Hyperdrive prod config, deploy prod —
  all blocked (see PROD DEPLOY above). Only after the eval gate +
  manual approval.
- NEVER open a PR. NEVER submit the Google Form.

## Reflection
- Staging and production are different promises — staging proved the code, but prod needed its own branch, gate, and approval.
- A stale banner string survived three renames; the live verify caught what the tests didn't.
- Next time: check the deployed banner text as part of every deploy, not just the API responses.
