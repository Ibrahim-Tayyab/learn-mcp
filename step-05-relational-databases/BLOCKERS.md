# Step 05 — Blockers: what cannot be done without the Neon account (and the step-04 code)

> Prepared 2026-12-03. Nothing in this file is a guess about an account
> that exists: every item below is something this design-only pass could
> not do, and states exactly what unblocks it.

## Blocked on the Neon account (nothing here can be verified until it exists)

1. **Neon account + project + branches.** Create the Neon project, a
   branch named `step-05`, and a `dev` branch cut from it (step README
   prompt 2). One Neon branch per step (AGENTS.md) — never apply these
   migrations to another step's branch. Also note the free-tier limit
   from STEP-MAP.md: Neon free allows 10 branches per project and steps
   05–20 need 16 + main, so a branch-cleanup (or second project)
   decision is due before step 13 at the latest.
2. **`NEON_URL` secret.** The connection string as a Wrangler secret
   (`wrangler secret put`) and in `.dev.vars` for local runs. It is
   **not** in this folder, not in git, and must never be committed.
   `.dev.vars.example` in this folder is still the stale step-03 copy
   ("Step 01 has no secrets") — the builder must add a `NEON_URL`
   placeholder line to it.
3. **Applying the migrations.** `000` → `001` → `002` → `003` on the
   `dev` branch first, then the `step-05` branch. Nothing in
   `db/migrations/` has been run, so the verification counts in
   `db/migrations/README.md` (flat 28 · quarantined 1 · customers 5 ·
   categories 3 · products 9 · orders 27 · order_items 27; flat revenue
   = normalized revenue + 2500.00) are **expected, not observed**.
4. **Tests against a real test database.** The step README requires
   tests that run against a test database the test run owns (a local
   Postgres or a Neon branch made for the run), not a mock. No test
   database exists yet, so no test has been written or run.
5. **The `pg` driver + migration runner.** `npm install pg`, the
   `db:migrate` script and `scripts/migrate.mjs` (contract in
   `db/migrations/README.md`) do not exist yet — writing them needs the
   connection string to test against. Do not run `npm install` until the
   re-base below is done, or the install lands in the wrong base.

## Step 04 re-base — DONE 2026-12-03 (was blocked, now unblocked)

6. **Re-base onto step 04 — DONE.** The finished step-04 code was
   copied flat over this folder (keeping this folder's `db/`,
   `DESIGN.md`, `QUESTIONS.md`, `BLOCKERS.md` and the step-05 README,
   md5-verified intact). `org_id` now comes from step 04's
   organization plugin via `resolveCaller()` in `src/auth.ts`, exactly
   as in step 04.
7. **Step-03 leftovers — DONE.** Worker `learn-mcp-step-05`, D1
   `learn-mcp-step-05-auth` (placeholder id until created after
   login), `compatibility_date` 2026-12-03, `BETTER_AUTH_URL` on port
   8792, KV `NOTES` binding removed, the notes tools, the `note://`
   resource and the `summarize_notes` prompt removed, `pg` 8.23.1 +
   `@types/pg` installed, `db:migrate` script + `scripts/migrate.mjs`
   written, `NEON_URL` placeholder added to `.dev.vars.example`, fresh
   `BETTER_AUTH_SECRET` placeholder (never a real value) in
   `.dev.vars.example`. Still open from this item: the D1 free-tier
   limit (10 databases per account, 17+ needed by step 20) — the same
   cleanup decision as Neon applies, due before step 13 at the latest.

## Blocked on a live deployment (needs the Cloudflare account)

8. **Deploy + live `/mcp` URL.** No Cloudflare account exists yet (the
   signup was blocked by a human-verification check on 2026-12-03 and
   is with Carlo). Without it there is no deployment, no live URL for
   `NOTES.md`, and no Claude/ChatGPT testing.
9. **Claude/ChatGPT verification + screenshots.** `claude.png` and
   `chatgpt.png` (model explaining the schema, answering a business
   question) need live client sessions via the parent browser tasks.
10. **`NOTES.md` walkthrough + Reflection.** The builder writes
    `NOTES.md` from `DESIGN.md` §2 + the ER diagram once the migrations
    have run live, with the real counts, the live `/mcp` URL first, and
    the three-line Reflection last (what was learned / what was hard /
    what to learn next). Do not copy the expected counts into NOTES.md
    as if they were observed.

## What the Step 05 builder does first, in order, once Neon exists

1. Confirm step 04 has landed; re-base this folder onto it and do the
   renames in item 7 above (including removing the KV notes tools and
   adding the `NEON_URL` placeholder to `.dev.vars.example`).
2. In the Neon console (or `neonctl`): project → branch `step-05` →
   `dev` branch from it.
3. `npm install pg`; write `scripts/migrate.mjs` + the `db:migrate`
   script per `db/migrations/README.md`; set `NEON_URL` as a Wrangler
   secret and in `.dev.vars`.
4. Apply `000`–`003` on the `dev` branch; run the verification counts
   and the anomaly queries from `DESIGN.md` §1; fix the SQL where the
   live results disagree with this design (and record the fix).
5. Run the seed-copy script into the builder's own company; write the
   three tools (`describe_schema`, `answer_business_question`,
   `compare_designs`) with the signatures in `DESIGN.md` §6 and the SQL
   in `QUESTIONS.md`; add the real-DB tests.
6. Deploy, test the four prompts from the step README prompt 7 in
   Claude and ChatGPT, write `NOTES.md`, take the screenshots, and only
   then tag `step-05-done`.
