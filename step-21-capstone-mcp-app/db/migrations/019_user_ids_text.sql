-- Step 21 (M3) — Migration 019: user-id columns are TEXT, and
-- suppliers are unique by name per company.
--
-- Two M2 schema bugs found by the M3 tools (test/inventory.test.ts):
--
-- 1. stock_movements.created_by and purchase_orders.created_by /
--    approved_by were typed UUID, and the M2 seed used UUID literals
--    for them — which hid the fact that real Better Auth user ids are
--    NOT UUIDs (nanoid-style strings such as
--    "vapUeGL3mbSd4KyrtDHejNX6txXQ2zDj"). Every M3 write that
--    records who did it therefore failed with "invalid input syntax
--    for type uuid". The established convention elsewhere in this
--    schema is user_id TEXT (migrations 010, 011, 015), and these
--    columns carry no foreign key, so the type change is safe:
--    existing UUID values cast to TEXT unchanged.
--
-- 2. suppliers had no UNIQUE (org_id, name), so the price-list
--    import's lookup-or-create (INSERT ... ON CONFLICT (org_id, name)
--    DO NOTHING) failed with "there is no unique or exclusion
--    constraint matching the ON CONFLICT specification", and the
--    import consumer retried the batch. One supplier per name per
--    company is the intended rule (the seed uses distinct names
--    within each company), so the constraint adds cleanly.
--
-- No RLS or grant changes: the columns keep their values; only the
-- type changes, and the new constraint only enforces a rule the seed
-- already satisfies.

ALTER TABLE stock_movements
  ALTER COLUMN created_by TYPE TEXT;
ALTER TABLE purchase_orders
  ALTER COLUMN created_by TYPE TEXT,
  ALTER COLUMN approved_by TYPE TEXT;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_org_name_unique UNIQUE (org_id, name);
