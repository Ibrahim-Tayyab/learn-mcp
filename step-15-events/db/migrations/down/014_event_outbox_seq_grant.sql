-- Down migration for 014_event_outbox_seq_grant.sql: revoke the
-- sequence grant (the outbox table itself is dropped by 013's down).

REVOKE USAGE, SELECT
  ON SEQUENCE event_outbox_seq_seq
  FROM stockroom_connector;
