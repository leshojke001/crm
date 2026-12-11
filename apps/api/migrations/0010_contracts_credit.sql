-- =============================================================================
-- 0010 — Contracts, credit control and receivables (stage 2.2).
-- A contract with a customer can override the company's payment terms, credit limit and price list while it is in
-- force. Orders and invoices remember their contract. Credit limit and a stop-shipment flag are checked when an
-- order is confirmed; members with finance.credit.manage can confirm anyway.
-- =============================================================================

CREATE TABLE app.contracts (
  tenant_id          uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL,
  number             text NOT NULL CHECK (length(number) BETWEEN 1 AND 50),
  title              text CHECK (length(title) <= 200),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','terminated')),
  signed_on          date,
  valid_from         date NOT NULL DEFAULT current_date,
  valid_to           date,                             -- NULL = open-ended
  payment_terms_days int CHECK (payment_terms_days BETWEEN 0 AND 365),
  credit_limit       numeric(19,4) CHECK (credit_limit >= 0),
  price_list_id      uuid,
  comment            text CHECK (length(comment) <= 2000),
  owner_id           uuid,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE UNIQUE INDEX contracts_number ON app.contracts (tenant_id, lower(number));
CREATE INDEX ON app.contracts (tenant_id, company_id, valid_from DESC);

ALTER TABLE app.companies
  ADD COLUMN credit_limit numeric(19,4) CHECK (credit_limit >= 0),     -- NULL = no limit
  ADD COLUMN is_blocked boolean NOT NULL DEFAULT false,                 -- stop shipments manually
  ADD COLUMN block_reason text CHECK (length(block_reason) <= 300),
  ADD COLUMN block_on_overdue boolean NOT NULL DEFAULT false;           -- no new orders while invoices are overdue

ALTER TABLE app.orders ADD COLUMN contract_id uuid,
  ADD FOREIGN KEY (tenant_id, contract_id) REFERENCES app.contracts ON DELETE SET NULL (contract_id);
ALTER TABLE app.invoices ADD COLUMN contract_id uuid,
  ADD FOREIGN KEY (tenant_id, contract_id) REFERENCES app.contracts ON DELETE SET NULL (contract_id);
CREATE INDEX ON app.invoices (tenant_id, company_id, issue_date);
CREATE INDEX ON app.returns (tenant_id, created_at);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.contracts FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.contracts TO crm_app;
SELECT app.enable_tenant_rls('app.contracts');

INSERT INTO platform.permissions (code, module, description) VALUES
  ('crm.contract.manage',   'crm',     'Create and edit contracts with clients'),
  ('finance.credit.manage', 'finance', 'Set credit limits, stop shipments, confirm orders over the limit');

-- Employees work with clients, so they keep contracts too; credit control stays with administrators.
ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope)
SELECT r.tenant_id, r.id, 'crm.contract.manage', 'all' FROM app.roles r WHERE r.system_key = 'employee'
ON CONFLICT DO NOTHING;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
