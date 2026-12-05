-- Step 15 — Migration 013: the event outbox (transactional outbox pattern).
-- One row per event, written in the SAME Neon transaction as the change
-- that caused it, so a rolled-back order never sends an event, and a
-- committed order never loses one. A queue consumer publishes from the
-- outbox afterwards (see src/events.ts), so a slow subscriber never
-- blocks create_order.
--
--   event_outbox: one row per emitted event, owned by the company the
--     event is about. `id` is the eventId (stable: a client that receives
--     the same event twice discards the copy). `seq` is a per-database
--     sequence — the ordering, and the opaque cursor `events/poll`
--     hands back. `dedup_key` is UNIQUE: `order:<orderId>` for
--     order.created, `threshold:<orgId>:<YYYY-MM>` for
--     sales.threshold_reached — a second order crossing the same month's
--     threshold inserts nothing (ON CONFLICT DO NOTHING), so the
--     threshold event fires once per month per company. `data` is the
--     minimal payload (IDs, never full records or personal data).
-- The org_id is TEXT (Better Auth string ids), like every other table.
-- Connector grants: SELECT, INSERT, UPDATE, DELETE (the tools read the
-- outbox via list_recent_events; the order tools insert; the queue
-- consumer marks published/failed). No CREATE, no TRUNCATE (revoked
-- from both roles, as in 005 — RLS does not apply to TRUNCATE).
-- RLS count: 13 -> 14 (production.test.ts).

CREATE TABLE IF NOT EXISTS event_outbox (
  org_id       TEXT NOT NULL,
  id           UUID NOT NULL DEFAULT gen_random_uuid(),
  seq          BIGSERIAL NOT NULL,
  name         TEXT NOT NULL CHECK (name IN ('order.created',
                                             'sales.threshold_reached')),
  dedup_key    TEXT NOT NULL UNIQUE,
  data         JSONB NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'published', 'failed')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_event_outbox_org_seq
  ON event_outbox (org_id, seq);

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON event_outbox
  TO stockroom_connector;

REVOKE TRUNCATE ON event_outbox
  FROM stockroom_connector, CURRENT_USER;
