-- =============================================================================
-- 0008 — Invoices to customers and payments (stage 1.6, part 2).
-- An invoice is issued from an order (its lines are copied) or by hand; payments are recorded against an
-- invoice (money in) or a customer return (refund, money out). invoices.amount_paid caches the payments.
-- =============================================================================

CREATE TABLE app.invoices (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  number          int NOT NULL,
  status          text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','partially_paid','paid','void')),
  company_id      uuid,
  contact_id      uuid,
  order_id        uuid,
  legal_entity_id uuid,                             -- seller; its requisites go on the printed invoice
  currency        char(3) NOT NULL REFERENCES platform.currencies,
  subtotal        numeric(19,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_total  numeric(19,4) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  tax_total       numeric(19,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total           numeric(19,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  amount_paid     numeric(19,4) NOT NULL DEFAULT 0,
  issue_date      date NOT NULL DEFAULT current_date,
  due_date        date,
  comment         text CHECK (length(comment) <= 2000),
  void_reason     text CHECK (length(void_reason) <= 500),
  voided_at       timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (amount_paid >= 0 AND amount_paid <= total),
  CHECK (due_date IS NULL OR due_date >= issue_date),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE SET NULL (order_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE SET NULL (legal_entity_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.invoices (tenant_id, issue_date DESC);
CREATE INDEX ON app.invoices (tenant_id, company_id);
CREATE INDEX ON app.invoices (tenant_id, order_id);
-- receivables: open invoices by due date
CREATE INDEX invoices_open ON app.invoices (tenant_id, due_date) WHERE status IN ('issued','partially_paid');

CREATE TABLE app.invoice_items (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  invoice_id    uuid NOT NULL,
  line_no       int NOT NULL,
  variant_id    uuid,
  order_item_id uuid,
  description   text NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  unit          text NOT NULL DEFAULT 'шт',
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  unit_price    numeric(19,4) NOT NULL CHECK (unit_price >= 0),
  discount_pct  numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  vat_rate      numeric(5,2) CHECK (vat_rate BETWEEN 0 AND 100),
  discount_total numeric(19,4) NOT NULL DEFAULT 0,
  tax_total     numeric(19,4) NOT NULL DEFAULT 0,
  line_total    numeric(19,4) NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE SET NULL (variant_id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items ON DELETE SET NULL (order_item_id)
);

CREATE TABLE app.payments (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  direction     text NOT NULL CHECK (direction IN ('in','out')),
  method        text NOT NULL CHECK (method IN ('cash','bank_transfer','card','online','other')),
  amount        numeric(19,4) NOT NULL CHECK (amount > 0),
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  invoice_id    uuid,
  return_id     uuid,
  company_id    uuid,
  paid_on       date NOT NULL DEFAULT current_date,
  reference     text CHECK (length(reference) <= 100),     -- bank document / receipt number
  comment       text CHECK (length(comment) <= 1000),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((direction = 'in') = (invoice_id IS NOT NULL) AND (direction = 'out') = (return_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices,
  FOREIGN KEY (tenant_id, return_id) REFERENCES app.returns,
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.payments (tenant_id, invoice_id);
CREATE INDEX ON app.payments (tenant_id, return_id);
CREATE INDEX ON app.payments (tenant_id, paid_on DESC);
CREATE INDEX ON app.payments (tenant_id, company_id);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.invoices FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE ON app.invoices TO crm_app;                     -- invoices are voided, not deleted
GRANT SELECT, INSERT, UPDATE, DELETE ON app.invoice_items, app.payments TO crm_app;
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY['app.invoices', 'app.invoice_items', 'app.payments']::regclass[]) AS t;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('finance.invoice.read',   'finance', 'View invoices and payments'),
  ('finance.invoice.manage', 'finance', 'Issue, edit and void invoices'),
  ('finance.payment.create', 'finance', 'Record payments and refunds'),
  ('finance.payment.delete', 'finance', 'Delete recorded payments');

ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope)
SELECT r.tenant_id, r.id, p.code, 'all'
FROM app.roles r CROSS JOIN (VALUES ('finance.invoice.read'), ('finance.invoice.manage'), ('finance.payment.create')) AS p(code)
WHERE r.system_key = 'employee'
ON CONFLICT DO NOTHING;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
