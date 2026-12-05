-- Step 08 — Migration 008: pgvector search (policy passages + product descriptions).
--
-- Enables the pgvector extension and adds two new tables, both under the
-- same forced row-level security as every other business table
-- (migration 005): policy_documents (one row per document per company)
-- and policy_passages (one row per rule, with its embedding). It also
-- adds a plain-language description and a description embedding to
-- products, so find_products can search the catalog by meaning.
--
-- One passage per rule: the passage's content is one numbered rule's
-- full text, self-contained, and `line` is the rule's number (1-based)
-- inside the document. The citation is therefore (document_id, line).
--
-- The migration writes one plain sentence per sample product into
-- `description` (the 9 seeded products, by name — every company that
-- holds a product of that name gets the same sentence, because the
-- description describes the product, not the company). It does NOT
-- fill description_embedding: embeddings are computed by `npm run
-- embed` after the migration, through the Worker AI binding / the
-- embed script, so a product row must be able to exist before its
-- embedding is computed. find_products skips rows whose
-- description_embedding IS NULL.
--
-- RLS on products is already FORCED from migration 005, so the
-- description UPDATE must set the company first — and it must do so
-- for EVERY company that holds products, not just the demo company
-- (the step-07 branch inherited live-test residue in several orgs).
-- The DO block below loops the distinct org_ids and sets
-- app.tenant_id per org (transaction-local, as the tools do) before
-- updating that org's products.
--
-- Connector grants: SELECT, INSERT, UPDATE, DELETE on both new
-- tables (the tools insert passages, replace documents and read them).
-- No CREATE, no TRUNCATE (revoked from both roles, as in 005 — RLS
-- does not apply to TRUNCATE). The products columns inherit the
-- existing products policy (policies are per-table, not per-column);
-- the connector role already holds SELECT/INSERT/UPDATE/DELETE on
-- products, so no new grant is needed there.
--
-- HNSW index: deliberately NOT created here. With a dozen passages a
-- sequential scan is the right plan (verified by EXPLAIN on the real
-- branch at deploy time, recorded in NOTES.md); an HNSW index is
-- approximate and only pays for itself on large tables. When the
-- passage count grows, add it in a follow-on migration with the
-- EXPLAIN evidence — do not add it blindly.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
  org_id       TEXT NOT NULL,
  document_id  TEXT NOT NULL,
  title        TEXT NOT NULL,
  version      INT  NOT NULL DEFAULT 1,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS policy_passages (
  org_id       TEXT NOT NULL,
  passage_id   UUID NOT NULL DEFAULT gen_random_uuid(),
  document_id  TEXT NOT NULL,
  line         INT  NOT NULL,
  content      TEXT NOT NULL,
  embedding    vector(1024) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, passage_id),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- One plain sentence per sample product, for every company holding it.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT DISTINCT org_id FROM products LOOP
    PERFORM set_config('app.tenant_id', r.org_id, true);
    UPDATE products
       SET description = CASE name
         WHEN 'Desk Lamp' THEN 'A small desk lamp with adjustable brightness for reading and working at a desk.'
         WHEN 'Ergonomic Chair' THEN 'An ergonomic office chair with lumbar support for sitting comfortably all day.'
         WHEN 'Filing Cabinet' THEN 'A lockable metal filing cabinet for storing paper files and office documents.'
         WHEN 'Keyboard' THEN 'A quiet wireless keyboard for typing at a computer desk.'
         WHEN 'Monitor' THEN 'A large flat monitor for viewing documents and video on a computer.'
         WHEN 'Notebook Set' THEN 'A set of lined paper notebooks for writing notes by hand.'
         WHEN 'Office Chair' THEN 'A wheeled office chair with a padded seat for working at a desk.'
         WHEN 'Standing Desk' THEN 'A height-adjustable standing desk for working while standing or sitting.'
         WHEN 'Wireless Mouse' THEN 'A wireless computer mouse for pointing and clicking on a screen.'
         ELSE description
       END
     WHERE org_id = r.org_id AND description IS NULL;
  END LOOP;
END $$;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON policy_documents, policy_passages
  TO stockroom_connector;

REVOKE TRUNCATE ON policy_documents, policy_passages
  FROM stockroom_connector, CURRENT_USER;
