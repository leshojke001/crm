-- =============================================================================
-- 0014 — Delivery services: Nova Poshta (stage 3.3).
-- An organization connects its own Nova Poshta business account (API key). A delivery note (ТТН / waybill) is made
-- for an order; the worker follows its status until it is delivered.
-- platform.shipment_tracking holds only ids and due times, so the worker can find due shipments of every organization.
-- =============================================================================

CREATE TABLE app.shipping_carriers (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('novaposhta','ukrposhta')),
  is_active   boolean NOT NULL DEFAULT true,
  secret_enc  bytea NOT NULL,                           -- API key (AES-256-GCM)
  settings    jsonb NOT NULL DEFAULT '{}',              -- sender, sender branch, defaults
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.shipping_carriers FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.shipping_carriers TO crm_app;
SELECT app.enable_tenant_rls('app.shipping_carriers');

CREATE TABLE app.shipments (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL,
  carrier         text NOT NULL CHECK (carrier IN ('novaposhta','ukrposhta')),
  tracking_number text NOT NULL CHECK (length(tracking_number) <= 40),
  external_ref    text CHECK (length(external_ref) <= 100),   -- carrier's document id (needed to delete it)
  status          text NOT NULL DEFAULT 'created' CHECK (status IN ('created','in_transit','arrived','delivered','returning','returned','canceled')),
  status_code     text CHECK (length(status_code) <= 20),
  status_text     text CHECK (length(status_text) <= 300),
  recipient       jsonb NOT NULL,                              -- name, phone, city, branch as sent to the carrier
  payer           text NOT NULL CHECK (payer IN ('sender','recipient')),
  weight          numeric(10,3) NOT NULL CHECK (weight > 0),
  seats           int NOT NULL DEFAULT 1 CHECK (seats BETWEEN 1 AND 100),
  declared_value  numeric(19,4) NOT NULL CHECK (declared_value >= 0),
  cod_amount      numeric(19,4) CHECK (cod_amount > 0),        -- cash on delivery (накладений платіж)
  delivery_cost   numeric(19,4),
  estimated_delivery date,
  delivered_at    timestamptz,
  tracked_at      timestamptz,
  last_event      jsonb,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, carrier, tracking_number),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.shipments (tenant_id, order_id);
CREATE INDEX ON app.shipments (tenant_id, status, created_at DESC);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.shipments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.shipments TO crm_app;
SELECT app.enable_tenant_rls('app.shipments');

CREATE TABLE platform.shipment_tracking (
  shipment_id  uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  due_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES app.shipments ON DELETE CASCADE
);
CREATE INDEX ON platform.shipment_tracking (due_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.shipment_tracking TO crm_app;
-- The worker reads and leases due rows of every organization (ids only); an organization queues only its own.
ALTER TABLE platform.shipment_tracking ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.shipment_tracking FORCE ROW LEVEL SECURITY;
CREATE POLICY shipment_tracking_worker ON platform.shipment_tracking FOR SELECT USING (true);
CREATE POLICY shipment_tracking_lease ON platform.shipment_tracking FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY shipment_tracking_done ON platform.shipment_tracking FOR DELETE USING (true);
CREATE POLICY shipment_tracking_insert ON platform.shipment_tracking FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id());

INSERT INTO platform.permissions (code, module, description) VALUES
  ('integration.carrier.manage', 'integrations', 'Connect delivery services (Nova Poshta)');
