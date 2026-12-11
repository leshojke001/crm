-- =============================================================================
-- 0019 — ПДВ (stage 3.6c): tax invoices (податкові накладні) by the first-event rule and adjustments (розрахунки
-- коригування) for customer returns, with registration deadlines. Registration in ЄРПН happens in M.E.Doc / Вчасно;
-- here the accountant records the registration number.
-- =============================================================================

ALTER TABLE app.products ADD COLUMN uktzed text CHECK (uktzed ~ '^[0-9]{4,10}$|^[0-9]{2}\.[0-9]{2}(\.[0-9]{1,2}){0,2}$');
COMMENT ON COLUMN app.products.uktzed IS 'УКТ ЗЕД code of goods or ДКПП code of services, printed on tax invoices';
ALTER TABLE app.companies ADD COLUMN vat_number text CHECK (vat_number ~ '^[0-9]{9,12}$');
COMMENT ON COLUMN app.companies.vat_number IS 'ІПН платника ПДВ of the customer; empty = not a VAT payer';

CREATE TABLE app.vat_settings (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  is_enabled      boolean NOT NULL DEFAULT false,
  start_date      date NOT NULL,                        -- events before it get no tax invoice
  last_error      text CHECK (length(last_error) <= 500),
  last_error_at   timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, legal_entity_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.vat_settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE ON app.vat_settings TO crm_app;
SELECT app.enable_tenant_rls('app.vat_settings');

CREATE TABLE app.tax_invoices (
  tenant_id        uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id  uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('tax_invoice', 'adjustment')),
  number           integer NOT NULL CHECK (number > 0),  -- per legal entity, kind and month
  issue_date       date NOT NULL,                         -- date of the first event
  first_event      text NOT NULL CHECK (first_event IN ('shipment', 'payment', 'return')),
  company_id       uuid,
  buyer_name       text NOT NULL CHECK (length(buyer_name) <= 300),
  buyer_vat_number text NOT NULL CHECK (buyer_vat_number ~ '^[0-9]{9,12}$'),  -- 100000000000 = неплатник
  non_payer        boolean NOT NULL DEFAULT false,         -- складена на неплатника (тип причини 02)
  order_id         uuid,
  invoice_id       uuid,
  payment_id       uuid,
  return_id        uuid,
  corrects_id      uuid,
  total            numeric(19,4) NOT NULL,                 -- with VAT; negative for an adjustment
  base_amount      numeric(19,4) NOT NULL,
  vat_amount       numeric(19,4) NOT NULL,
  currency         char(3) NOT NULL,
  lines            jsonb NOT NULL,                         -- [{name, uktzed, unit, qty, price, base, vatRate, vat}]
  deadline         date NOT NULL,                          -- last day to register in ЄРПН
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'registered', 'canceled')),
  registration_no  text CHECK (length(registration_no) <= 40),
  registered_on    date,
  cancel_reason    text CHECK (length(cancel_reason) <= 300),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, kind, number, issue_date),
  CHECK (kind <> 'adjustment' OR corrects_id IS NOT NULL),
  CHECK (status <> 'registered' OR (registration_no IS NOT NULL AND registered_on IS NOT NULL)),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, corrects_id) REFERENCES app.tax_invoices,
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices,
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments ON DELETE SET NULL (payment_id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES app.returns
);
CREATE INDEX ON app.tax_invoices (tenant_id, legal_entity_id, issue_date);
CREATE INDEX ON app.tax_invoices (tenant_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX ON app.tax_invoices (tenant_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX tax_invoice_one_per_return ON app.tax_invoices (tenant_id, return_id) WHERE return_id IS NOT NULL AND status <> 'canceled';
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.tax_invoices FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE ON app.tax_invoices TO crm_app;
SELECT app.enable_tenant_rls('app.tax_invoices');

-- A registered tax invoice is final: only the registration fields may be set, once.
CREATE FUNCTION app.guard_tax_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'tax invoice % is %', OLD.id, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.legal_entity_id, NEW.kind, NEW.number, NEW.issue_date, NEW.total, NEW.base_amount, NEW.vat_amount, NEW.lines)
     IS DISTINCT FROM (OLD.legal_entity_id, OLD.kind, OLD.number, OLD.issue_date, OLD.total, OLD.base_amount, OLD.vat_amount, OLD.lines) THEN
    RAISE EXCEPTION 'tax invoice % content is immutable', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_guard BEFORE UPDATE ON app.tax_invoices FOR EACH ROW EXECUTE FUNCTION app.guard_tax_invoice();

INSERT INTO platform.permissions (code, module, description) VALUES
  ('accounting.vat.manage', 'accounting', 'Turn on tax invoices, record their registration, cancel drafts');
