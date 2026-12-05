-- Step 12 — Down-migration for 010: drop the imports tables.

DROP TABLE IF EXISTS import_rows;
DROP TABLE IF EXISTS imports;
