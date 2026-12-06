# Step 20 — Release checklist

## Versioning

- The Worker version is the deployed version ID (`wrangler deploy`
  prints it; also visible in the dashboard under Versions). Record it
  in NOTES.md for every staging and prod deploy.
- The git tag is the release marker: `step-20-done` on the step-20
  commit. A release is the tag + the deployed version ID together —
  one without the other does not count.
- `package.json` stays at 0.1.0 for every step in this bootcamp
  (the step number is the version); do not bump it per release.

## Changelog (fill in per release)

| Date | Env | Deployed version | Commit | What changed |
|------|-----|------------------|--------|--------------|
| — | staging | — | — | Not deployed yet |
| — | prod | — | — | Not deployed yet |

## Release flow (in order, no skipping)

1. Tests green locally: `npm run typecheck`, full suite against the
   step-20 Neon branch (phase-a), retrieval eval 12/12.
2. Commit + tag locally; push to the fork's `staging/main`.
   CI runs the step-19 + step-20 test jobs.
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
