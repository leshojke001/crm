-- =============================================================================
-- 0011 — Online shop integrations (stage 2.3, OpenCart first).
-- A shop connects with an API key. It pulls prices and free stock from andQ (matched by SKU) and pushes its
-- orders, which become andQ orders on behalf of the integration's responsible employee.
-- Keys are stored only as SHA-256 hashes, in platform.integration_keys, so an incoming request can find its
-- organization before the tenant context (RLS) is set.
-- =============================================================================

CREATE TABLE app.integrations (
  tenant_id      uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  kind           text NOT NULL DEFAULT 'opencart' CHECK (kind IN ('opencart')),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  shop_url       text CHECK (length(shop_url) <= 300),
  warehouse_id   uuid NOT NULL,                     -- stock for the shop, and where its orders are shipped from
  price_list_id  uuid,                              -- NULL = base prices
  member_id      uuid NOT NULL,                     -- responsible employee: shop orders are created on their behalf
  key_prefix     text NOT NULL,                     -- first characters of the key, to recognize it in the list
  is_active      boolean NOT NULL DEFAULT true,
  last_feed_at   timestamptz,
  last_order_at  timestamptz,
  last_error     text CHECK (length(last_error) <= 500),
  last_error_at  timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE UNIQUE INDEX integrations_name ON app.integrations (tenant_id, lower(name));
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.integrations FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.integrations TO crm_app;
SELECT app.enable_tenant_rls('app.integrations');

CREATE TABLE platform.integration_keys (
  key_hash       bytea PRIMARY KEY,                 -- SHA-256 of the key; the key itself is shown once
  tenant_id      uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  integration_id uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE CASCADE
);
CREATE UNIQUE INDEX ON platform.integration_keys (tenant_id, integration_id);
GRANT SELECT, INSERT, DELETE ON platform.integration_keys TO crm_app;
-- Looking up a key works across organizations (the hash of a secret is the only way in);
-- keys are added and removed only by their own organization.
ALTER TABLE platform.integration_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.integration_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY integration_keys_lookup ON platform.integration_keys FOR SELECT USING (true);
CREATE POLICY integration_keys_insert ON platform.integration_keys FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY integration_keys_delete ON platform.integration_keys FOR DELETE USING (tenant_id = app.current_tenant_id());

-- Where an order came from. A shop order is unique per integration by the shop's own order id.
ALTER TABLE app.orders
  ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','opencart')),
  ADD COLUMN integration_id uuid,
  ADD COLUMN external_id text CHECK (length(external_id) <= 64),
  ADD COLUMN external_number text CHECK (length(external_number) <= 64),
  ADD FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE SET NULL (integration_id);
CREATE UNIQUE INDEX orders_external ON app.orders (tenant_id, integration_id, external_id) WHERE external_id IS NOT NULL;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('integration.shop.manage', 'integrations', 'Connect online shops and manage their API keys');
