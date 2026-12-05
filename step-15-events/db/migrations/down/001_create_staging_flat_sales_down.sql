-- Down-migration for 001_create_staging_flat_sales.sql.
-- Drops the whole staging schema (flat_sales plus, if 003 has run,
-- unmigrated_rows — use the 003 down-migration first on a populated
-- database so the quarantine table is emptied deliberately, not
-- silently). Dev branches and test databases only: this deletes the
-- seeded year of sales.

DROP SCHEMA IF EXISTS staging CASCADE;
