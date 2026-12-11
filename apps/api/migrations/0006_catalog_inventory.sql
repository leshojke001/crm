-- =============================================================================
-- 0006 — Catalog of goods and services, warehouses, stock, lots and serial numbers (stage 1.5).
-- Stock changes only through posted stock documents (receipt, write-off, transfer, count);
-- every change is an append-only movement, levels are kept in sync in the same transaction.
-- =============================================================================

CREATE TABLE app.units (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  code          text NOT NULL CHECK (length(code) BETWEEN 1 AND 12),   -- шт, кг, м, л …
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  is_fractional boolean NOT NULL DEFAULT false,                         -- 1.25 кг is fine, 1.5 шт is not
  sort_order    int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX units_code ON app.units (tenant_id, lower(code));

CREATE TABLE app.product_categories (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  parent_id   uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  sort_order  int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.product_categories ON DELETE SET NULL (parent_id)
);
CREATE UNIQUE INDEX product_categories_name ON app.product_categories (tenant_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

-- A product card; what is sold and stocked is a variant (SKU). A simple product has one variant.
CREATE TABLE app.products (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  kind            text NOT NULL DEFAULT 'goods' CHECK (kind IN ('goods','service')),
  name            text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  description     text,
  category_id     uuid,
  unit_id         uuid NOT NULL,
  brand           text,
  vat_rate        numeric(5,2) CHECK (vat_rate BETWEEN 0 AND 100),   -- NULL = not subject to VAT
  tracking        text NOT NULL DEFAULT 'none' CHECK (tracking IN ('none','lot','serial')),
  shelf_life_days int CHECK (shelf_life_days > 0),
  is_active       boolean NOT NULL DEFAULT true,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (kind = 'goods' OR tracking = 'none'),
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.product_categories ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES app.units,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX products_search ON app.products USING gin (lower(name || ' ' || coalesce(brand, '')) gin_trgm_ops);

CREATE TABLE app.product_variants (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL,
  name        text,                                   -- "Червоний, XL"; NULL for a simple product
  sku         text NOT NULL CHECK (length(sku) BETWEEN 1 AND 64),
  barcode     text,
  price       numeric(19,4) NOT NULL DEFAULT 0 CHECK (price >= 0),
  cost_price  numeric(19,4) CHECK (cost_price >= 0),  -- last purchase cost; visible with catalog.cost.read
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  sort_order  int NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES app.products ON DELETE CASCADE
);
CREATE UNIQUE INDEX product_variants_sku ON app.product_variants (tenant_id, lower(sku)) WHERE deleted_at IS NULL;
CREATE INDEX product_variants_barcode ON app.product_variants (tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX ON app.product_variants (tenant_id, product_id);

CREATE TABLE app.warehouses (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  code        text,
  branch_id   uuid,
  address     text,
  is_default  boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true,
  allow_negative_stock boolean NOT NULL DEFAULT false,     -- only for goods without lots / serial numbers
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id)
);
CREATE UNIQUE INDEX warehouses_one_default ON app.warehouses (tenant_id) WHERE is_default;
CREATE UNIQUE INDEX warehouses_name ON app.warehouses (tenant_id, lower(name));

-- Current stock (kept in sync with stock_movements in the same transaction)
CREATE TABLE app.stock_levels (
  tenant_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  on_hand       numeric(19,4) NOT NULL DEFAULT 0,
  reserved      numeric(19,4) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  min_qty       numeric(19,4) CHECK (min_qty >= 0),       -- "low stock" threshold
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, warehouse_id, variant_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);
CREATE INDEX ON app.stock_levels (tenant_id, variant_id);

-- A lot (batch): received goods with production / expiry dates and cost
CREATE TABLE app.inventory_lots (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  variant_id      uuid NOT NULL,
  lot_number      text NOT NULL CHECK (length(lot_number) BETWEEN 1 AND 64),
  supplier_id     uuid,
  manufactured_on date,
  expires_on      date,
  unit_cost       numeric(19,4) CHECK (unit_cost >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, variant_id, id),
  CHECK (expires_on IS NULL OR manufactured_on IS NULL OR expires_on >= manufactured_on),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES app.companies ON DELETE SET NULL (supplier_id)
);
CREATE UNIQUE INDEX inventory_lots_number ON app.inventory_lots (tenant_id, variant_id, lower(lot_number));
CREATE INDEX lots_fefo ON app.inventory_lots (tenant_id, variant_id, expires_on NULLS LAST, created_at);

CREATE TABLE app.stock_lot_levels (
  tenant_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  lot_id        uuid NOT NULL,
  on_hand       numeric(19,4) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  PRIMARY KEY (tenant_id, warehouse_id, lot_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id, lot_id) REFERENCES app.inventory_lots (tenant_id, variant_id, id) ON DELETE CASCADE
);

-- One physical unit with its own number, where it is and what happened to it
CREATE TABLE app.serial_numbers (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  variant_id    uuid NOT NULL,
  serial        text NOT NULL CHECK (length(serial) BETWEEN 1 AND 80),
  status        text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','sold','written_off','canceled')),   -- canceled: its receipt was canceled
  warehouse_id  uuid,                                      -- where it is while in stock
  unit_cost     numeric(19,4),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'in_stock') = (warehouse_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses
);
CREATE UNIQUE INDEX serial_numbers_serial ON app.serial_numbers (tenant_id, variant_id, lower(serial));
CREATE INDEX ON app.serial_numbers (tenant_id, warehouse_id, variant_id) WHERE status = 'in_stock';

-- Stock documents: receipt (from a supplier), write-off, transfer between warehouses, stock count
CREATE TABLE app.stock_documents (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('receipt','write_off','transfer','count')),
  number        int NOT NULL,                              -- per kind
  status        text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','canceled')),
  warehouse_id  uuid NOT NULL,                             -- source for write-off / transfer, target for receipt
  to_warehouse_id uuid,                                    -- transfer target
  supplier_id   uuid,
  doc_date      date NOT NULL DEFAULT current_date,
  supplier_ref  text,                                      -- supplier's invoice number
  comment       text,
  currency      char(3) REFERENCES platform.currencies,   -- currency of unit costs (receipts)
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  canceled_at   timestamptz,
  canceled_by   uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind, number),
  CHECK ((kind = 'transfer') = (to_warehouse_id IS NOT NULL)),
  CHECK (to_warehouse_id IS NULL OR to_warehouse_id <> warehouse_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, to_warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES app.companies ON DELETE SET NULL (supplier_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, canceled_by) REFERENCES app.members ON DELETE SET NULL (canceled_by)
);
CREATE INDEX ON app.stock_documents (tenant_id, created_at DESC);

CREATE TABLE app.stock_document_lines (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL,
  line_no       int NOT NULL,
  variant_id    uuid NOT NULL,
  qty           numeric(19,4) NOT NULL,                    -- receipt / write-off / transfer: > 0; count: counted quantity
  unit_cost     numeric(19,4) CHECK (unit_cost >= 0),
  lot_number    text,                                      -- receipts of lot goods
  manufactured_on date,
  expires_on    date,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES app.stock_documents ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants
);
CREATE INDEX ON app.stock_document_lines (tenant_id, document_id, line_no);

-- The journal of stock: the only source of truth, never changed (a cancellation adds reverse movements)
CREATE TABLE app.stock_movements (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty <> 0),   -- + in, − out
  reason        text NOT NULL CHECK (reason IN ('receipt','write_off','transfer_in','transfer_out','count','cancel','sale','return')),
  lot_id        uuid,
  serial_id     uuid,
  unit_cost     numeric(19,4),
  document_id   uuid,
  line_id       uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),     -- keeps the order of movements within one document
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT stock_mov_serial_qty CHECK (serial_id IS NULL OR abs(qty) = 1),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants,
  FOREIGN KEY (tenant_id, variant_id, lot_id) REFERENCES app.inventory_lots (tenant_id, variant_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES app.serial_numbers,
  FOREIGN KEY (tenant_id, document_id) REFERENCES app.stock_documents,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.stock_movements (tenant_id, variant_id, created_at DESC);
CREATE INDEX ON app.stock_movements (tenant_id, document_id);
CREATE INDEX ON app.stock_movements (tenant_id, serial_id) WHERE serial_id IS NOT NULL;

CREATE TABLE app.document_counters (
  tenant_id uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  kind      text NOT NULL,
  last      int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, kind)
);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.products         FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.product_variants FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.warehouses       FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.stock_levels     FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.serial_numbers   FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON app.units, app.product_categories TO crm_app;
GRANT SELECT, INSERT, UPDATE ON app.products, app.product_variants, app.warehouses TO crm_app;   -- removal is soft
GRANT SELECT, INSERT, UPDATE ON app.stock_levels, app.stock_lot_levels, app.inventory_lots, app.serial_numbers TO crm_app;
GRANT SELECT, INSERT, UPDATE ON app.stock_documents, app.document_counters TO crm_app;
GRANT SELECT, INSERT ON app.stock_document_lines, app.stock_movements TO crm_app;                 -- append-only
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY[
  'app.units', 'app.product_categories', 'app.products', 'app.product_variants', 'app.warehouses', 'app.stock_levels',
  'app.inventory_lots', 'app.stock_lot_levels', 'app.serial_numbers', 'app.stock_documents', 'app.stock_document_lines',
  'app.stock_movements', 'app.document_counters']::regclass[]) AS t;

-- Units and the main warehouse of an organization, in its language. Called when an organization is created.
CREATE OR REPLACE FUNCTION app.seed_inventory(p_tenant uuid, p_locale text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_locale = 'uk' THEN
    INSERT INTO app.units (tenant_id, code, name, is_fractional, sort_order) VALUES
      (p_tenant, 'шт', 'Штука', false, 1), (p_tenant, 'кг', 'Кілограм', true, 2), (p_tenant, 'г', 'Грам', true, 3),
      (p_tenant, 'л', 'Літр', true, 4), (p_tenant, 'м', 'Метр', true, 5), (p_tenant, 'м²', 'Квадратний метр', true, 6),
      (p_tenant, 'уп', 'Упаковка', false, 7), (p_tenant, 'год', 'Година', true, 8), (p_tenant, 'посл', 'Послуга', false, 9);
    INSERT INTO app.warehouses (tenant_id, name, is_default) VALUES (p_tenant, 'Основний склад', true);
  ELSE
    INSERT INTO app.units (tenant_id, code, name, is_fractional, sort_order) VALUES
      (p_tenant, 'pcs', 'Piece', false, 1), (p_tenant, 'kg', 'Kilogram', true, 2), (p_tenant, 'g', 'Gram', true, 3),
      (p_tenant, 'l', 'Litre', true, 4), (p_tenant, 'm', 'Metre', true, 5), (p_tenant, 'm²', 'Square metre', true, 6),
      (p_tenant, 'pack', 'Pack', false, 7), (p_tenant, 'h', 'Hour', true, 8), (p_tenant, 'svc', 'Service', false, 9);
    INSERT INTO app.warehouses (tenant_id, name, is_default) VALUES (p_tenant, 'Main warehouse', true);
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.seed_inventory(uuid, text) TO crm_app;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('catalog.product.read',     'catalog',   'View goods, services and prices'),
  ('catalog.product.manage',   'catalog',   'Create and edit goods, services, categories and units'),
  ('catalog.cost.read',        'catalog',   'See purchase costs'),
  ('inventory.stock.read',     'inventory', 'View stock, lots, serial numbers and stock documents'),
  ('inventory.document.post',  'inventory', 'Post receipts, write-offs, transfers and stock counts'),
  ('inventory.document.cancel','inventory', 'Cancel posted stock documents'),
  ('inventory.warehouse.manage','inventory','Manage warehouses');

-- Existing organizations: units, the main warehouse and read access for employees.
ALTER TABLE platform.tenants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.units NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.warehouses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
SELECT app.seed_inventory(t.id, t.default_locale) FROM platform.tenants t;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope)
SELECT r.tenant_id, r.id, p.code, 'all'
FROM app.roles r CROSS JOIN (VALUES ('catalog.product.read'), ('inventory.stock.read')) AS p(code)
WHERE r.system_key = 'employee'
ON CONFLICT DO NOTHING;
ALTER TABLE platform.tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE app.units FORCE ROW LEVEL SECURITY;
ALTER TABLE app.warehouses FORCE ROW LEVEL SECURITY;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
