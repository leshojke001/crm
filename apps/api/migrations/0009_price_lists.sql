-- =============================================================================
-- 0009 — Customer prices (stage 2.1): price lists with quantity tiers and a personal discount per company.
-- Price of a line = the company's price list (the largest tier whose min_qty ≤ qty; a variant not in the
-- list gets its base price adjusted by base_discount_pct), otherwise the variant's base price.
-- The company's default discount is then applied as the line discount.
-- =============================================================================

CREATE TABLE app.price_lists (
  tenant_id         uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  currency          char(3) NOT NULL REFERENCES platform.currencies,
  -- for variants that are not listed: base price × (1 − pct/100); a negative value is a markup
  base_discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (base_discount_pct BETWEEN -100 AND 100),
  valid_from        date,
  valid_to          date,
  is_active         boolean NOT NULL DEFAULT true,
  comment           text CHECK (length(comment) <= 1000),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX price_lists_name ON app.price_lists (tenant_id, lower(name));

CREATE TABLE app.price_list_items (
  tenant_id     uuid NOT NULL,
  price_list_id uuid NOT NULL,
  variant_id    uuid NOT NULL,
  min_qty       numeric(19,4) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  price         numeric(19,4) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (tenant_id, price_list_id, variant_id, min_qty),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);
CREATE INDEX ON app.price_list_items (tenant_id, variant_id);

ALTER TABLE app.companies
  ADD COLUMN price_list_id uuid,
  ADD COLUMN default_discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (default_discount_pct BETWEEN 0 AND 100),
  ADD FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id);
CREATE INDEX ON app.companies (tenant_id, price_list_id) WHERE price_list_id IS NOT NULL;

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.price_lists FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON app.price_lists, app.price_list_items TO crm_app;
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY['app.price_lists', 'app.price_list_items']::regclass[]) AS t;

-- Viewing price lists comes with catalog.product.read; changing them is for administrators by default.
INSERT INTO platform.permissions (code, module, description) VALUES
  ('catalog.pricelist.manage', 'catalog', 'Create and edit price lists');
