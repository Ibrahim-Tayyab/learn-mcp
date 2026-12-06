-- Down-migration for 006 (dev/test databases only, by hand, in reverse
-- order: 007 first, then 006). Drops the tenants table; the grants and
-- the TRUNCATE revoke go away with it. Delete the schema_migrations
-- row for 006 by hand afterwards (or the runner refuses to re-apply it).

DROP TABLE IF EXISTS tenants CASCADE;
