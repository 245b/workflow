CREATE TABLE IF NOT EXISTS webhook_events (
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  signature TEXT NOT NULL,
  signature_ts BIGINT NOT NULL,
  payload_hash TEXT NOT NULL,
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workflow_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_node ON webhook_events (node_id);
CREATE INDEX IF NOT EXISTS idx_webhook_events_received_at ON webhook_events (received_at);
