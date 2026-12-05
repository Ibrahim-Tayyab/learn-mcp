-- Down-migration for 007 (dev/test databases only, by hand, in reverse
-- order: 007 first, then 006). Drops the company_settings table; the
-- grants and the TRUNCATE revoke go away with it. Delete the
-- schema_migrations row for 007 by hand afterwards (or the runner
-- refuses to re-apply it).

DROP TABLE IF EXISTS company_settings CASCADE;
