-- Step 21 (M2) — Migration 018: supplier documents + passages
-- (search by meaning, step 8 pattern, adapted).
--
-- supplier_documents (one row per document per company) and
-- supplier_document_passages (one row per numbered passage, with its
-- embedding), both under the same forced row-level security as every
-- other business table (migration 005): ENABLE + FORCE, one
-- tenant_isolation policy FOR ALL TO PUBLIC with USING and WITH
-- CHECK on org_id = current_setting('app.tenant_id', true).
--
-- One passage per rule: the passage's content is one rule's full
-- text, self-contained, and `line` is the rule's number (1-based)
-- inside the document. The citation is therefore (document_id, line).
--
-- The embedding columns are NULLABLE on purpose: embeddings are
-- computed by `npm run embed` after the migration, through the
-- Worker AI binding / the embed script, so a document or passage row
-- must be able to exist before its embedding is computed (same as
-- migration 008, which left products.description_embedding
-- nullable). Search tools skip rows whose embedding IS NULL.
--
-- HNSW index: deliberately NOT created here. With a handful of
-- passages a sequential scan is the right plan (migration 008); an
-- HNSW index is approximate and only pays for itself on large
-- tables. When the passage count grows, add it in a follow-on
-- migration with the EXPLAIN evidence — do not add it blindly.
--
-- Connector grants: SELECT, INSERT, UPDATE, DELETE on both tables
-- (the tools insert passages, replace documents and read them). No
-- CREATE, no TRUNCATE (revoked from both roles, as in 005 — RLS
-- does not apply to TRUNCATE).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS supplier_documents (
  org_id      TEXT NOT NULL,
  id          UUID NOT NULL DEFAULT gen_random_uuid(),
  supplier_id UUID,
  title       TEXT NOT NULL CHECK (length(trim(title)) > 0),
  body        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, supplier_id)
    REFERENCES suppliers (org_id, id)
    ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS supplier_document_passages (
  org_id      TEXT NOT NULL,
  id          UUID NOT NULL DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL,
  line        INT NOT NULL CHECK (line > 0),
  text        TEXT NOT NULL,
  embedding   vector(1024),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, document_id)
    REFERENCES supplier_documents (org_id, id)
    ON DELETE CASCADE,
  UNIQUE (org_id, document_id, line)
);

CREATE INDEX IF NOT EXISTS idx_supplier_documents_org_supplier
  ON supplier_documents (org_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_doc_passages_org_document
  ON supplier_document_passages (org_id, document_id);

ALTER TABLE supplier_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON supplier_documents
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE supplier_document_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_document_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON supplier_document_passages
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON supplier_documents, supplier_document_passages
  TO stockroom_connector;

REVOKE TRUNCATE ON supplier_documents, supplier_document_passages
  FROM stockroom_connector, CURRENT_USER;
