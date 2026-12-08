# Step 21 — Release checklist

## Versioning

- The Worker version is the deployed version ID (`wrangler deploy`
  prints it; also visible in the dashboard under Versions). Record it
  in NOTES.md for every staging and prod deploy.
- The git tag is the release marker: `step-21-done` on the step-21
  commit. A release is the tag + the deployed version ID together —
  one without the other does not count.
- `package.json` stays at 0.1.0 for every step in this bootcamp
  (the step number is the version); do not bump it per release.

## Changelog (fill in per release)

| Date | Env | Deployed version | Commit | What changed |
|------|-----|------------------|--------|--------------|
| 2026-12-07 | staging | 79b1f79a-14f7-482f-869c-7a0237b842e8 | — (not committed yet; commit+tag at M10) | Step 21 capstone first staging deploy: 41 tools, 5 widgets, 2 skills, PO draft DO, CSV import + DLQ, weekly-reorder skill, supplier-terms search. Live /mcp verify 81 passed / 0 failed. |
| — | prod | — | — | Not deployed yet (not approved; prod D1 blocked — see Known limits). |

## M8 staging release (Dec 7 2026)

- **Staging URL:** https://learn-mcp-step-21-staging.caruseibu.workers.dev/mcp
- **Deployed version:** 79b1f79a-14f7-482f-869c-7a0237b842e8 (final; after the rollback drill redeploy — see below).
- **Staging D1 (auth):** learn-mcp-step-21-auth-staging, id 0cb3d7ff-9f43-473c-a25f-3e9292905bd4; auth migrations 0000 + 0001 applied, 19 tables.
- **Staging KV (settings):** learn-mcp-step-21-settings-staging, id bc350b7da26444d7b1843aafdc95438c.
- **Staging Hyperdrive:** learn-mcp-step-21-staging, id aa7f7027154a412e848f0b0ed6a3aea9, caching OFF, for Neon branch step-21-capstone. Created Dec 7 after the final phase-a run (fresh connector password, in-process). The stale learn-mcp-step-20-staging Hyperdrive config (64c16d43…, branch expired Dec 7 05:18 PKT) was deleted first to free one of the 10 config slots.
- **Staging queues:** learn-mcp-step-21-price-imports-staging (46f891bd2cf74099a930b23ae8b6701a) + DLQ learn-mcp-step-21-price-imports-staging-dlq (f9672a4831644b62a5084fc207553004).
- **Staging secrets:** BETTER_AUTH_SECRET + REQUEST_STATE_HMAC_KEY set via `wrangler secret put --env staging` (values from the step's .dev.vars). No Stripe secrets — step 21 has no billing.
- **Live /mcp verify:** 81 passed / 0 failed, twice (first on version c8904038, again on the final version 79b1f79a after the rollback drill). Full OAuth flow for two users, 41 tools, 7 resources (5 widgets + 2 skills), widget fetch, Alice/Bob isolation, stock + PO lifecycle (draft → approve → send → receive), audit_log 16 rows. Log: `~/workspace/hackathon-mcp/live-verify-step21-staging.log`. Live-verify OAuth client `live-verify-step21` is registered in the staging D1 (redirect http://localhost:9999/callback, resource = staging /mcp URL).
- **Final phase-a run:** full suite green before Hyperdrive creation — 14 files, 171 passed, 7 skipped, 0 failed (first run); second run also exit 0. The phase-a run is NOT re-run after deploy: each run rotates the connector password and would stale the Hyperdrive config.
- **Rollback drill:** practiced Dec 7 — see the table below.

## Known limits (M8)

- **Prod D1 blocked:** the free plan is at 10/10 D1 databases; creating learn-mcp-step-21-auth (prod) needs a second deletion (next oldest is learn-mcp-step-15-auth). No D1 was deleted for this. Prod deploy is not approved.
- **Prod deploy not approved:** no prod Neon branch, no CI production gate, no Carlo manual approval. Staging only.
- **Neon branch expiry:** the step-21-capstone branch auto-deletes Dec 8 13:59 PKT. If it expires before the demo, recreate it (parent step-11, same name) and reapply migrations 000–015 + 017–020.
- **Rollback + secrets:** Worker secrets are versioned. Rolling back to a version created BEFORE the secrets were set breaks auth (discovery + /mcp return 500, error 1101) even though `wrangler secret list` still shows the secrets — the old version does not have them bound. A rollback must go to a version created AFTER the secrets were set, or be followed by a redeploy. Proven in the Dec 7 drill (see below).

## Release flow (in order, no skipping)

1. Tests green locally: `npm run typecheck`, full suite against the
   step-21-capstone Neon branch (phase-a), retrieval eval 12/12.
2. Commit + tag locally; push to the fork's `staging/main`.
   CI runs the step-20 + step-21 test jobs.
3. CI deploys to **staging** automatically (`deploy-staging` job).
4. Live `/mcp` verify against staging (the throwaway verify script
   pattern from steps 12–17, or the TEST-PLAN.md staging run).
5. Automated eval vs staging (`eval-gate-staging` job). If the pass
   rate drops, the release is BLOCKED — fix, do not approve.
   Without an Anthropic API key the keyed parts SKIP; the manual
   eval pass in TEST-PLAN.md is then required before approval.
6. Cross-tenant suite passes against staging.
7. **Manual approval** — a human (Carlo/parent) approves the
   `production` environment in GitHub (required reviewers), or, if
   the fork's settings block that, approves in chat before anyone
   runs the prod deploy by hand. Never bypass the gate.
8. CI deploys to **prod** (`deploy-prod` job).
9. Live `/mcp` verify against prod + TEST-PLAN.md prod run.
10. Watch the logs/traces (step 17 structured logging) for 30 min:
    error rate, 401s (expected: unauthenticated probes), slow tools,
    queue DLQ depth, Workflow runs stuck in `waiting_approval`.

## Gradual rollout

- There is no traffic splitting on the free plan: a deploy replaces
  the Worker version for all clients at once. "Gradual" here means
  staging first, prod only after the eval gate + manual approval,
  and the prod verify immediately after. Do not claim a canary
  rollout that does not exist.
- If a deploy is bad, roll back (below) — do not deploy a fix on top
  of a broken prod while users are hitting it.

## Rollback

- `npx wrangler rollback --env production` (or the dashboard:
  Worker → Versions → pick the previous version → Rollback).
  Verify the previous version serves: GET / shows the old version,
  one read-only tool call works, one sign-in works.
- Rollback does NOT roll back the Neon database or the D1 auth
  database. Step 20 adds migration 016 (plans + billing), so a
  rollback is safe. Any future step that adds a migration must say
  in its NOTES.md whether its rollback is safe with the new schema.
- Record every rollback here: date, env, from version, to version,
  reason, verify result.

## Practice rollback (must be performed, not just documented)

1. Deploy a deliberately-bad version to **staging** (e.g. a build
   with a broken tool description — never a broken auth path).
2. Confirm staging is broken (one tool call fails).
3. Roll back staging with `wrangler rollback --env staging`.
4. Confirm staging serves the previous version again.
5. Record the commands + outcome below. A rollback that was never
   practiced does not count.

| Date | Env | Bad version | Rolled back to | Outcome |
|------|-----|-------------|----------------|---------|
| 2026-12-07 | staging | c8904038 (the verified good version — rolled back FROM it as the drill) | aff5b1c7 (first staging deploy) then redeployed to 79b1f79a | Practiced: `wrangler rollback aff5b1c7-8693-441e-9e49-e899e629d298 --env staging` moved 100% of traffic to aff5b1c7 (confirmed "Current Version ID: aff5b1c7…"). GET / still 200, BUT discovery + /mcp returned 500 (error 1101) — aff5b1c7 predates the staging secrets, and secrets are versioned, so that version has no BETTER_AUTH_SECRET bound even though `wrangler secret list` still shows them. Lesson recorded in Known limits. Rolled forward with `npm run deploy:staging` → version 79b1f79a, discovery 200, unauthenticated /mcp 401, full live verify re-run 81 passed / 0 failed. |
| 2026-12-06 | staging | 3092f6e0 (broken list_orders description) | 8a665f6a (the verified good version) | Practiced: bad version deployed, `wrangler rollback --env staging` restored 8a665f6a at 100% of traffic; GET / step-19 banner re-verified live; bad edit reverted in the tree before commit. (The unauthenticated tools/list curl check was inconclusive — the endpoint requires auth — the deploy version id is the breakage evidence.) |
| 2026-12-06 | staging | a08eb3cc (banner changed to "step 20 ROLLBACK-TEST") | 80153779 (the verified good version) | Practiced: bad version deployed, banner confirmed live showing ROLLBACK-TEST, `wrangler rollback --env staging` restored 80153779; GET / step-20 banner re-verified live (200) and unauthenticated /mcp still 401; bad edit reverted in the tree (src/index.ts restored from backup) before commit. |

## What to watch after each release

- Structured log lines (step 17): one JSON line per tool call,
  start + completion, never args/row contents/secrets/SQL.
- Error rate and 5xx count in Workers metrics.
- Queue DLQ depth (order-imports + events, per env).
- Workflow runs stuck in `waiting_approval` > 1h (stale approvals).
- Threshold events firing more than once per crossing.
- Any cross-tenant leak report — treat as stop-the-release.
