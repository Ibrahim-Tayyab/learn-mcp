# db/migrations — numbered migrations for Step 06

## Files (apply in numeric order, exactly once each)

| File | What it does |
| --- | --- |
| `000_schema_migrations.sql` | Tracking table `public.schema_migrations` (version, applied_at). No down-migration — dropping it would make the runner re-apply everything. |
| `001_create_staging_flat_sales.sql` | `staging` schema + `staging.flat_sales` (the messy spreadsheet, no keys) + 28 seeded rows / 27 orders for `org_demo_stockroom`, Jan–Dec 2026. |
| `002_create_normalized_tables.sql` | 3NF tables `customers`, `categories`, `products`, `orders`, `order_items`, composite `(org_id, id)` keys, FKs including `org_id`, CHECK/UNIQUE constraints, indexes. |
| `003_migrate_flat_to_normalized.sql` | Moves flat rows into the 3NF tables; quarantines the un-splittable multi-product row in `staging.unmigrated_rows`. |
| `004_create_connector_role.sql` | Least-privilege role `stockroom_connector` (NOLOGIN, NOBYPASSRLS — created in SQL, never in the console, which would give it BYPASSRLS) + grants: SELECT/INSERT/UPDATE/DELETE on the five business tables, SELECT on `staging.flat_sales`, USAGE on the schemas. The password is set out of band by the operator when the Hyperdrive config is created — never in this file. |
| `005_enable_row_level_security.sql` | ENABLE + FORCE RLS on the five business tables and `staging.flat_sales`, one `tenant_isolation` policy per table (FOR ALL TO PUBLIC, USING and WITH CHECK `org_id = current_setting('app.tenant_id', true)`), and REVOKE TRUNCATE from the connector role and the owner (RLS does not apply to TRUNCATE). |
| `down/001_…_down.sql`, `down/002_…_down.sql`, `down/003_…_down.sql` | Down-migrations, in reverse order (003 → 002 → 001). Destructive, dev/test databases only. |
| `down/005_enable_row_level_security_down.sql`, `down/004_create_connector_role_down.sql` | Down-migrations for 005 then 004, in that order. Dev/test databases only. |

## Runner contract (to be implemented by the Step 05 builder)

- New npm script `db:migrate` running a small Node script (e.g.
  `scripts/migrate.mjs`, `pg` driver, connection string from `NEON_URL`
  in `.dev.vars` locally / the Wrangler secret when deployed — never
  committed, never in code).
- The runner: connects with `pg` (attach an error listener to every
  `Client`, per the step README prompt 3, so a dropped connection is
  logged instead of crashing as an unhandled error); creates
  `schema_migrations` if missing; reads `db/migrations/*.sql` in numeric
  order; skips versions already recorded; applies each unapplied file in
  a single transaction; records its version on success; stops at the
  first failure without recording that version.
- The runner connects as the OWNER (NEON_URL). It must NOT run through
  Hyperdrive and must NOT connect as the connector role (which cannot
  change the schema). Migrations 001–003 run BEFORE 005 enables RLS,
  so the seed data is already in place when the policies turn on; only
  scripts that run AFTER 005 (the seed copy in `db/seed/`) must set
  the tenant themselves — see that file's header for the temp-table
  reason (one transaction can only ever see one company's rows).
- Down-migrations are NOT run by `db:migrate`. They are applied by hand
  (`psql -f down/005_… -f down/004_… -f down/003_… -f down/002_… -f down/001_…`) on a dev branch or
  test database, and the runner's `schema_migrations` rows for those
  versions must be deleted by hand afterwards (or the runner refuses to
  re-apply them).
- Target database: the Neon branch `step-06` (and a `dev` branch cut from
  it for experiments, per the step README prompt 2). Never run these
  against another step's branch — one Neon branch per step (AGENTS.md).
- Tests run against a test database the test run owns (a local Postgres
  or a Neon branch made for the run), not a mock — a mock cannot catch a
  wrong SQL statement (step README prompt 2).

## Verification counts after 003 (builder runs these live)

`flat_sales` 28 · `unmigrated_rows` 1 · `customers` 5 · `categories` 3 ·
`products` 9 · `orders` 27 · `order_items` 27. Flat revenue
`SUM(line_total)` must equal normalized `SUM(quantity * unit_price)` +
2500.00 (the quarantined row).

## Verification counts after 005 (builder runs these live)

The step-05 counts above still hold, plus: 6 tables have RLS enabled
+ forced (the five business tables + `staging.flat_sales`), 6
`tenant_isolation` policies exist, the `stockroom_connector` role
exists with `rolbypassrls = false`, and neither the connector role nor
the owner can `TRUNCATE` a business table. See
`test/production.test.ts` for the checks.

