# Step 06 — Blockers: what cannot be done without the Neon account, the Cloudflare account, and a verified Step 05

> Updated 2026-12-04 (build done locally, uncommitted). Items 1–3
> are RESOLVED (step 05 verified, committed b59db2e, tagged
> step-05-done; the stale prep copy was synced from that commit; the
> renames are done). Items 6–7 are PARTLY resolved: migrations 004–005
> are written and verified on real PostgreSQL 19.0 via PGlite
> (35/35 checks — counts, RLS, role, TRUNCATE revokes, matrix,
> bug-1 demo, seed copy), but NOT yet on Neon, and the 15 real-DB
> vitest tests have never run. Items 4, 5, 9–13 are still BLOCKED, and
> nothing below invents an account, a URL, a credential or a test
> result. No NEON_URL exists in this environment.

## Resolved: Step 05 is verified (the base is verified now)

1. **Step 05 is DONE.** Migrations 000–003 ran live against the
   `step-05` Neon branch on 2026-12-04, counts confirmed, 36/36
   tests passed, committed b59db2e, tagged `step-05-done`. The
   step-06 copy was synced from that commit (four files +
   `test/raw-imports.d.ts`) before the build started.
2. **The `step-05` Neon branch exists** (project
   `square-forest-28692239`, branches `step-05` + `dev`). The
   `step-06` branch still has to be cut from it (item 4).
3. **The step-06 renames are DONE.** Worker `learn-mcp-step-06`, D1
   `learn-mcp-step-06-auth`, server name, `BETTER_AUTH_URL` port 8793
   (confirmed free), `compatibility_date` 2026-12-03 (today in UTC),
   fresh `BETTER_AUTH_SECRET` in the git-ignored `.dev.vars`.
   `npm install` and `npm run typecheck` both pass.

## Blocked on the Neon account (branches + URL still missing)

4. **Neon branches.** The project exists (`square-forest-28692239`)
   with `step-05` + `dev`, but the `step-06` branch (production, cut
   from `step-05`) and its `dev` branch have NOT been created. Until
   they exist there is no Hyperdrive target and no database for the
   migrations or the data-matrix tests.
5. **`NEON_URL` (owner connection string).** Needed by the migration
   runner (`scripts/migrate.mjs`) and by hand-run `psql` — read from
   the git-ignored `.dev.vars`, never committed, never in
   `wrangler.jsonc`. It does NOT exist in this environment (checked:
   absent from env, never written to any file). After the move to
   Hyperdrive it is the *migration/owner* string only, not a Worker
   secret (DESIGN.md §2). A temporary `DATABASE_URL` secret pointed
   at the branch is deleted once Hyperdrive is bound.
6. **Applying the new migrations — WRITTEN, verified on PGlite, not
   yet on Neon.** `004` (connector role) and `005` (RLS + policies +
   TRUNCATE revokes) exist, with down-migrations, and all six
   migrations apply cleanly on real PostgreSQL 19.0 via PGlite
   (35/35 checks: counts, RLS, role, TRUNCATE revokes, matrix,
   bug-1 demo, seed copy — see NOTES.md). They have NOT run against
   any Neon branch: the role creation, the `FORCE` behaviour, the
   `rolbypassrls` check and the seed-script tenant setting still need
   a live-branch run to be called verified on Neon.
7. **Tests against a real test database — WRITTEN, not yet run.** The
   data-matrix test, the role/TRUNCATE/RLS-counts tests, the
   planted-bug demonstrations and the static query check are all
   written in `test/production.test.ts`; the static query check runs
   in the default suite (no DB needed), but the 9 real-DB tests in
   that file + the 6 in `test/sales.test.ts` are skipped until
   `NEON_URL` + `NEON_TEST_URL` point at the same throwaway test
   database with migrations 000–005 applied. The planted-bug runs
   for bug 2 (a tool changed to skip `forTenant`) and bug 3 (a
   removed `org_id` filter) still have to be executed there — only
   the bug-1 mechanism was demonstrated (on PGlite).
8. **Branch budget.** After this step the project holds 5 of the 10
   free-tier branches (DESIGN.md §8). The cleanup-or-second-project
   decision is due before step 13 at the latest; nothing in this step
   forces it yet, but the builder must not create throwaway test
   branches without deleting them.

## Blocked on the Cloudflare account (deploy + Hyperdrive gates)

9. **Cloudflare login — RESOLVED 2026-12-04 ~02:32 PKT.** The API
token works: `wrangler whoami` authenticates as caruseibu@gmail.com
(via the `CLOUDFLARE_API_TOKEN` env var; the saved token is a
surrogate that the VM egress swaps for the real token — never write
it to a file). D1 database `learn-mcp-step-06-auth` created
(347533df-cd2d-4ff7-95b8-5fb0b3ae061e, WNAM), auth migration
`0000_dashing_toad_men.sql` applied `--remote` (45 commands), fresh
production `BETTER_AUTH_SECRET` uploaded via `wrangler secret put`
(never the local dev secret, never recorded), and `wrangler.jsonc`
now carries the real D1 id. What is STILL blocked is Hyperdrive:
`wrangler hyperdrive list` and the API list endpoint both return
HTTP 403 / error 10000 Authentication error — the token lacks
Hyperdrive permission (and `User->Memberships->Read`). Fix the token
scope (parent/Carlo, via the secure form) before creating any
Hyperdrive config.
10. **Hyperdrive config.** Blocked on the token scope above AND on the
`step-06` Neon branch from item 4. The query-caching-OFF setting
cannot be verified until the config exists. The code already
supports the binding (`resolveConnectionString` prefers
`HYPERDRIVE` over `NEON_URL`); `wrangler.jsonc` carries the block
commented out, ready to uncomment with the real id.
11. **Deploy + live `/mcp` URL.** No deployment until items 9–10 are
    done. Without it there is no NOTES.md live URL, and no
    Claude/ChatGPT testing.
12. **Claude/ChatGPT verification + screenshots.** `claude.png` and
    `chatgpt.png` (paging through orders and creating an order in
    Claude and ChatGPT) need live client sessions via the parent
    browser tasks. The README's prompt 7 (prompts to try, and how to
    confirm requests went through Hyperdrive) cannot be exercised
    until deployment. The MCP Inspector CLI was also tried locally
    and fails in this environment with its own error (see NOTES.md) —
    the curl JSON-RPC proof covers the same surface for now.
13. **`NOTES.md` + Reflection — DONE as far as local verification
    goes.** `NOTES.md` is written with the local + PGlite verification
    record, the which-check-catches-which-bug section and the
    three-line Reflection; the live `/mcp` URL line still says local
    only and must be replaced after deployment. No expected counts
    were copied in as observed — every number in NOTES.md was
    observed (tests, curl, PGlite).

## Resolved: `npm install` + typecheck + tests (were blocked on the prep)

14. **DONE.** `npm install` ran (247 packages), `package-lock.json`
    regenerated; `npm run typecheck` passes; `npm test` passes 44/59
    with 15 skipped (the real-DB blocks). `worker-configuration.d.ts`
    regenerated by `wrangler types`.

## What the Step 06 finisher does next, in order, once unblocked

1. In the Neon console (or `neonctl`): branch `step-06` from the
   `step-05` branch → `dev` branch from `step-06`.
2. Set the owner `NEON_URL` in `.dev.vars` (env var only, never
   committed); run `npm run db:migrate` on the `dev` branch, then
   the `step-06` branch; verify the counts (flat 28 · unmigrated 1 ·
   customers 5 · categories 3 · products 9 · orders 27 · order_items
   27; flat revenue = normalized + 2500.00; 6 tables RLS
   enabled+forced; 6 policies; `rolbypassrls = false`).
3. Set `NEON_URL` + `NEON_TEST_URL` to the same throwaway test
   database, run `npm test` (the 15 real-DB tests un-skip), plant
   bugs 2 and 3, show each being caught by the right check, remove
   them.
4. `wrangler login`; `wrangler d1 create learn-mcp-step-06-auth`;
   `wrangler d1 migrations apply … --remote`; `wrangler secret put
   BETTER_AUTH_SECRET` (fresh production secret); set the connector
   role's password out of band; create the Hyperdrive config (query
   caching OFF) in front of the `step-06` branch, uncomment the
   Hyperdrive block in `wrangler.jsonc`, delete any temporary
   `DATABASE_URL` secret.
5. `npm run deploy`; verify the live `/mcp` URL (tools/list + the
   README prompt-7 flows); test in Claude and ChatGPT; take
   `claude.png` / `chatgpt.png`; update the NOTES.md URL line.
6. Only then: commit (`step-06: ...`) and tag `step-06-done`.
