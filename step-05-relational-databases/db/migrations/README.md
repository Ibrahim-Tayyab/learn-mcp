# db/migrations — numbered migrations for Step 05

## Files (apply in numeric order, exactly once each)

| File | What it does |
| --- | --- |
| `000_schema_migrations.sql` | Tracking table `public.schema_migrations` (version, applied_at). No down-migration — dropping it would make the runner re-apply everything. |
| `001_create_staging_flat_sales.sql` | `staging` schema + `staging.flat_sales` (the messy spreadsheet, no keys) + 28 seeded rows / 27 orders for `org_demo_stockroom`, Jan–Dec 2026. |
| `002_create_normalized_tables.sql` | 3NF tables `customers`, `categories`, `products`, `orders`, `order_items`, composite `(org_id, id)` keys, FKs including `org_id`, CHECK/UNIQUE constraints, indexes. |
| `003_migrate_flat_to_normalized.sql` | Moves flat rows into the 3NF tables; quarantines the un-splittable multi-product row in `staging.unmigrated_rows`. |
| `down/001_…_down.sql`, `down/002_…_down.sql`, `down/003_…_down.sql` | Down-migrations, in reverse order (003 → 002 → 001). Destructive, dev/test databases only. |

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
- Down-migrations are NOT run by `db:migrate`. They are applied by hand
  (`psql -f down/003_… -f down/002_… -f down/001_…`) on a dev branch or
  test database, and the runner's `schema_migrations` rows for those
  versions must be deleted by hand afterwards (or the runner refuses to
  re-apply them).
- Target database: the Neon branch `step-05` (and a `dev` branch cut from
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
