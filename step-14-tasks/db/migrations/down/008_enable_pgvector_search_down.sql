-- Step 08 — Down-migration 008 (dev only, by hand, reverse order).
-- Drops the two search tables and the products columns added by
-- migration 008. The vector extension is NOT dropped: another step
-- may share it. Delete the matching schema_migrations row by hand
-- afterwards.

DROP TABLE IF EXISTS policy_passages;
DROP TABLE IF EXISTS policy_documents;
ALTER TABLE products
  DROP COLUMN IF EXISTS description_embedding,
  DROP COLUMN IF EXISTS description;
