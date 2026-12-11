-- =============================================================================
-- 0012 — Webhooks (stage 3.1).
-- An organization subscribes HTTPS endpoints to events (order.created, invoice.*…). Each event becomes a delivery in
-- the same transaction as the change; a background worker posts it with an HMAC signature and retries with backoff.
-- platform.webhook_queue holds only ids and due times, so the worker can find due deliveries of every organization
-- before it switches into that organization's context.
-- =============================================================================

CREATE TABLE app.webhook_endpoints (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  url             text NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 500),
  description     text CHECK (length(description) <= 200),
  events          text[] NOT NULL CHECK (cardinality(events) > 0),   -- {'order.created','invoice.*','*'}
  secret_enc      bytea NOT NULL,                                     -- AES-256-GCM, see common/crypto.ts
  is_active       boolean NOT NULL DEFAULT true,
  failure_count   int NOT NULL DEFAULT 0,                             -- failed deliveries in a row
  disabled_reason text,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.webhook_endpoints FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.webhook_endpoints TO crm_app;
SELECT app.enable_tenant_rls('app.webhook_endpoints');

CREATE TABLE app.webhook_deliveries (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  endpoint_id     uuid NOT NULL,
  event_id        uuid NOT NULL,                     -- the same for every endpoint of one event (X-Andq-Event-Id)
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  response_status int,
  response_body   text CHECK (length(response_body) <= 1000),
  error           text CHECK (length(error) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES app.webhook_endpoints ON DELETE CASCADE
);
CREATE INDEX ON app.webhook_deliveries (tenant_id, endpoint_id, created_at DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON app.webhook_deliveries TO crm_app;
SELECT app.enable_tenant_rls('app.webhook_deliveries');

CREATE TABLE platform.webhook_queue (
  delivery_id  uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  due_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES app.webhook_deliveries ON DELETE CASCADE
);
CREATE INDEX ON platform.webhook_queue (due_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.webhook_queue TO crm_app;
-- The worker reads and leases due rows of every organization (ids only); an organization queues only its own.
ALTER TABLE platform.webhook_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.webhook_queue FORCE ROW LEVEL SECURITY;
CREATE POLICY webhook_queue_worker ON platform.webhook_queue FOR SELECT USING (true);
CREATE POLICY webhook_queue_lease ON platform.webhook_queue FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY webhook_queue_done ON platform.webhook_queue FOR DELETE USING (true);
CREATE POLICY webhook_queue_insert ON platform.webhook_queue FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id());

INSERT INTO platform.permissions (code, module, description) VALUES
  ('integration.webhook.manage', 'integrations', 'Manage webhooks: subscribe external systems to events');
