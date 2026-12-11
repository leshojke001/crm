-- =============================================================================
-- 0009 — B2B pricing (stage 2.1): price lists with wholesale tiers, personal discounts and discount rules.
-- Price of a line = price-list price for the quantity (or the list's rule from the retail / purchase price),
-- else the variant's own price; the discount = the best of the customer's personal discount and the
-- matching discount rules (they do not add up). Prices include VAT, as everywhere else.
-- =============================================================================

CREATE TABLE app.price_lists (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),     -- 'Опт', 'Дилер', 'Експорт EUR'
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  -- products that are not listed: price = base × (1 + adjust_pct / 100); base = retail price or purchase price
  base_kind     text NOT NULL DEFAULT 'price' CHECK (base_kind IN ('price','cost')),
  adjust_pct    numeric(7,2) NOT NULL DEFAULT 0 CHECK (adjust_pct BETWEEN -100 AND 1000),
  is_active     boolean NOT NULL DEFAULT true,
  comment       text CHECK (length(comment) <= 1000),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE UNIQUE INDEX price_lists_name ON app.price_lists (tenant_id, lower(name));

-- A price of a variant in a list; several rows with different min_qty are wholesale tiers.
CREATE TABLE app.price_list_items (
  tenant_id     uuid NOT NULL,
  price_list_id uuid NOT NULL,
  variant_id    uuid NOT NULL,
  min_qty       numeric(19,4) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  price         numeric(19,4) NOT NULL CHECK (price >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, price_list_id, variant_id, min_qty),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);
CREATE INDEX ON app.price_list_items (tenant_id, variant_id);

-- Commercial terms of a customer
ALTER TABLE app.companies
  ADD COLUMN price_list_id uuid,
  ADD COLUMN discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  ADD FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id);
CREATE INDEX ON app.companies (tenant_id, price_list_id) WHERE price_list_id IS NOT NULL;

-- Discount rules: for everybody or for one customer; on everything, a category (with its subcategories) or a product;
-- optionally from a quantity in the line and within dates.
CREATE TABLE app.discount_rules (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  company_id    uuid,                                  -- NULL = every customer
  category_id   uuid,                                  -- NULL with product_id NULL = everything
  product_id    uuid,
  discount_pct  numeric(5,2) NOT NULL CHECK (discount_pct > 0 AND discount_pct <= 100),
  min_qty       numeric(19,4) CHECK (min_qty > 0),
  valid_from    date,
  valid_to      date,
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (category_id IS NULL OR product_id IS NULL),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.product_categories ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES app.products ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.discount_rules (tenant_id, company_id);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.price_lists FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.discount_rules FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON app.price_lists, app.price_list_items, app.discount_rules TO crm_app;
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY['app.price_lists', 'app.price_list_items', 'app.discount_rules']::regclass[]) AS t;

-- Administrators get it automatically; employees see the prices in orders but do not change the terms.
INSERT INTO platform.permissions (code, module, description) VALUES
  ('sales.pricing.manage', 'b2b', 'Manage price lists, discount rules and customer commercial terms');
