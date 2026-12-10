ALTER TABLE sales.events ADD COLUMN actor_id text;
ALTER TABLE sales.events ADD COLUMN queued_at timestamptz;

CREATE INDEX events_pending_dispatch ON sales.events (org_id, event_seq)
  WHERE queued_at IS NULL AND actor_id IS NOT NULL;

GRANT UPDATE (queued_at) ON sales.events TO stockroom_step15_connector;
