-- Step 15 — Migration 014: grant the event-outbox sequence to the connector.
--
-- Migration 013 gave stockroom_connector SELECT/INSERT/UPDATE/DELETE on
-- event_outbox, but `seq` is a BIGSERIAL — its implicit sequence
-- event_outbox_seq_seq needs USAGE + SELECT as well, or every INSERT
-- into the outbox fails with "permission denied for sequence
-- event_outbox_seq_seq". That is what live create_order hit: the
-- outbox insert runs in the same transaction as the order, so the whole
-- order failed. The test suite never caught it because the test database
-- runs as the owner, not as stockroom_connector.
--
-- This is the first sequence in the schema — every earlier table uses
-- UUID ids (gen_random_uuid), so no earlier migration needed a sequence
-- grant. The grant is idempotent, and the down migration revokes it.

GRANT USAGE, SELECT
  ON SEQUENCE event_outbox_seq_seq
  TO stockroom_connector;
