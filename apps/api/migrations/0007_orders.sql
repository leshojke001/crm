-- =============================================================================
-- 0007 — Customer orders and returns (stage 1.6, part 1).
-- An order reserves goods when confirmed and takes them from the warehouse when shipped:
-- the shipment and a return are stock documents of their own kinds, so stock changes stay in one journal.
-- Prices include VAT (as usual in Ukrainian retail and B2B price lists); VAT is extracted per line.
-- =============================================================================

CREATE TABLE app.orders (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        int NOT NULL,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','shipped','completed','canceled')),
  company_id    uuid,
  contact_id    uuid,
  deal_id       uuid,
  warehouse_id  uuid NOT NULL,
  owner_id      uuid,
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  subtotal      numeric(19,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),         -- before discounts
  discount_total numeric(19,4) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  tax_total     numeric(19,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),        -- VAT included in total
  total         numeric(19,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  returned_total numeric(19,4) NOT NULL DEFAULT 0 CHECK (returned_total >= 0),
  delivery_address text CHECK (length(delivery_address) <= 500),
  comment       text CHECK (length(comment) <= 2000),
  ordered_at    timestamptz NOT NULL DEFAULT now(),
  confirmed_at  timestamptz,
  shipped_at    timestamptz,
  completed_at  timestamptz,
  canceled_at   timestamptz,
  cancel_reason text CHECK (length(cancel_reason) <= 500),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE SET NULL (deal_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.orders (tenant_id, status, ordered_at DESC);
CREATE INDEX ON app.orders (tenant_id, ordered_at DESC);
CREATE INDEX ON app.orders (tenant_id, company_id);
CREATE INDEX ON app.orders (tenant_id, contact_id);
CREATE INDEX ON app.orders (tenant_id, deal_id);

CREATE TABLE app.order_items (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL,
  line_no       int NOT NULL,
  variant_id    uuid NOT NULL,
  name          text NOT NULL,                       -- snapshot at order time
  sku           text NOT NULL,
  unit          text NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  unit_price    numeric(19,4) NOT NULL CHECK (unit_price >= 0),
  discount_pct  numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  vat_rate      numeric(5,2) CHECK (vat_rate BETWEEN 0 AND 100),
  discount_total numeric(19,4) NOT NULL DEFAULT 0,
  tax_total     numeric(19,4) NOT NULL DEFAULT 0,
  line_total    numeric(19,4) NOT NULL,
  qty_shipped   numeric(19,4) NOT NULL DEFAULT 0,
  qty_returned  numeric(19,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, order_id, line_no),
  CHECK (qty_shipped >= 0 AND qty_shipped <= qty AND qty_returned >= 0 AND qty_returned <= qty_shipped),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants
);
CREATE INDEX ON app.order_items (tenant_id, variant_id);

CREATE TABLE app.order_status_history (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL,
  from_status   text,
  to_status     text NOT NULL,
  comment       text,
  changed_by    uuid,
  changed_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, changed_by) REFERENCES app.members ON DELETE SET NULL (changed_by)
);
CREATE INDEX ON app.order_status_history (tenant_id, order_id, changed_at);

CREATE TABLE app.returns (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        int NOT NULL,
  order_id      uuid NOT NULL,
  warehouse_id  uuid NOT NULL,                       -- where restocked goods go
  reason        text CHECK (length(reason) <= 500),
  refund_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  stock_document_id uuid,                            -- the restock (none when nothing goes back to stock)
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, stock_document_id) REFERENCES app.stock_documents,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.returns (tenant_id, order_id);

CREATE TABLE app.return_items (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  return_id     uuid NOT NULL,
  order_item_id uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  restock       boolean NOT NULL DEFAULT true,
  amount        numeric(19,4) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  serials       text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES app.returns ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items
);

-- Shipments and returns are stock documents linked to their order
ALTER TABLE app.stock_documents DROP CONSTRAINT stock_documents_kind_check;
ALTER TABLE app.stock_documents ADD CONSTRAINT stock_documents_kind_check
  CHECK (kind IN ('receipt','write_off','transfer','count','shipment','return'));
ALTER TABLE app.stock_documents ADD COLUMN order_id uuid;
ALTER TABLE app.stock_documents ADD FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders;
ALTER TABLE app.stock_documents ADD CHECK ((kind IN ('shipment','return')) = (order_id IS NOT NULL));
CREATE INDEX ON app.stock_documents (tenant_id, order_id) WHERE order_id IS NOT NULL;

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.orders FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE ON app.orders, app.returns TO crm_app;          -- orders are canceled, not deleted
GRANT SELECT, INSERT, UPDATE, DELETE ON app.order_items TO crm_app;          -- items change while the order is open
GRANT SELECT, INSERT ON app.order_status_history, app.return_items TO crm_app;
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY[
  'app.orders', 'app.order_items', 'app.order_status_history', 'app.returns', 'app.return_items']::regclass[]) AS t;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('sales.order.read',   'sales', 'View orders and returns'),
  ('sales.order.manage', 'sales', 'Create, edit, confirm, complete and cancel orders'),
  ('sales.order.ship',   'sales', 'Ship orders (takes goods from the warehouse)'),
  ('sales.return.manage','sales', 'Accept customer returns');

-- Existing organizations: employees take and ship orders by default (the owner can narrow it in roles).
ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope)
SELECT r.tenant_id, r.id, p.code, 'all'
FROM app.roles r CROSS JOIN (VALUES ('sales.order.read'), ('sales.order.manage'), ('sales.order.ship'), ('sales.return.manage')) AS p(code)
WHERE r.system_key = 'employee'
ON CONFLICT DO NOTHING;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
