-- Down-migration for 013: drop the event outbox table.
DROP TABLE IF EXISTS event_outbox;
