-- 0023 — Organization balance (stage 5.3): prepaid money for paid services (SMS first).
-- The ledger (balance_transactions) is append-only; the current balance is kept by a trigger in the same
-- transaction and can never go below the allowed overdraft. Top-ups are paid by invoice like the subscription.

CREATE TABLE platform.tenant_balances (
  tenant_id        uuid PRIMARY KEY REFERENCES platform.tenants ON DELETE CASCADE,
  balance          numeric(19,4) NOT NULL DEFAULT 0,
  overdraft_limit  numeric(19,4) NOT NULL DEFAULT 0 CHECK (overdraft_limit >= 0),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT balance_not_below_overdraft CHECK (balance >= -overdraft_limit)
);

CREATE TABLE platform.balance_transactions (
  id               bigserial PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('topup','usage','adjustment')),
  amount           numeric(19,4) NOT NULL CHECK (amount <> 0),       -- + credit, − debit, in the platform's balance currency
  metric           text,                                             -- usage: 'sms', …
  quantity         numeric(19,4),
  unit_price       numeric(19,4),
  description      text NOT NULL,
  ref              text,                                             -- e.g. message id
  billing_invoice_id uuid REFERENCES platform.billing_invoices,
  idempotency_key  text,
  created_by       uuid REFERENCES platform.users,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'usage' OR (amount < 0 AND metric IS NOT NULL)),
  CHECK (kind <> 'topup' OR amount > 0)
);
CREATE INDEX ON platform.balance_transactions (tenant_id, created_at DESC);
CREATE UNIQUE INDEX balance_tx_idem ON platform.balance_transactions (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Applies every ledger row to the balance (SECURITY DEFINER: the application role cannot write balances directly).
CREATE OR REPLACE FUNCTION platform.apply_balance_transaction() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = platform, pg_temp AS $$
BEGIN
  -- UPDATE first: the CHECK on a proposed INSERT row would reject a debit before ON CONFLICT is considered.
  UPDATE platform.tenant_balances SET balance = balance + NEW.amount, updated_at = now() WHERE tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    INSERT INTO platform.tenant_balances (tenant_id, balance) VALUES (NEW.tenant_id, NEW.amount);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_apply AFTER INSERT ON platform.balance_transactions FOR EACH ROW EXECUTE FUNCTION platform.apply_balance_transaction();

-- Invoices can also be top-ups of the balance.
ALTER TABLE platform.billing_invoices
  ADD COLUMN kind text NOT NULL DEFAULT 'subscription' CHECK (kind IN ('subscription','topup')),
  ALTER COLUMN plan_id DROP NOT NULL,
  ALTER COLUMN plan_name DROP NOT NULL,
  ALTER COLUMN period DROP NOT NULL,
  ALTER COLUMN period_from DROP NOT NULL,
  ALTER COLUMN period_to DROP NOT NULL,
  ADD CONSTRAINT billing_invoice_kind_fields CHECK (
    kind = 'topup' OR (plan_id IS NOT NULL AND plan_name IS NOT NULL AND period IS NOT NULL AND period_from IS NOT NULL AND period_to IS NOT NULL));

GRANT SELECT ON platform.tenant_balances TO crm_app;
GRANT SELECT, INSERT ON platform.balance_transactions TO crm_app;          -- append-only
GRANT USAGE ON SEQUENCE platform.balance_transactions_id_seq TO crm_app;
GRANT UPDATE (overdraft_limit) ON platform.tenant_balances TO crm_app;      -- platform admin only (RLS)
GRANT INSERT (tenant_id, overdraft_limit) ON platform.tenant_balances TO crm_app;

ALTER TABLE platform.tenant_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.tenant_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY balance_read ON platform.tenant_balances FOR SELECT
  USING (tenant_id = app.current_tenant_id() OR app.is_platform_admin());
-- The ledger trigger (runs as this migration's owner) keeps the balance of the organization in context.
CREATE POLICY balance_ledger_write ON platform.tenant_balances TO CURRENT_USER
  USING (tenant_id = app.current_tenant_id() OR app.is_platform_admin())
  WITH CHECK (tenant_id = app.current_tenant_id() OR app.is_platform_admin());
-- The application may only set the overdraft limit, as platform admin.
CREATE POLICY balance_admin_write ON platform.tenant_balances TO crm_app
  USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- An organization reads its own ledger and can only add usage charges; top-ups and adjustments are the platform admin's.
ALTER TABLE platform.balance_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.balance_transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY balance_tx_read ON platform.balance_transactions FOR SELECT
  USING (tenant_id = app.current_tenant_id() OR app.is_platform_admin());
CREATE POLICY balance_tx_usage ON platform.balance_transactions FOR INSERT
  WITH CHECK (tenant_id = app.current_tenant_id() AND kind = 'usage');
CREATE POLICY balance_tx_admin ON platform.balance_transactions FOR INSERT
  WITH CHECK (app.is_platform_admin());
