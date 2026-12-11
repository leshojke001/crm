-- 0022 — Manual subscription billing (stage 5.2): invoices for a plan and period, paid by bank transfer
-- and marked as paid by the platform owner; overdue subscriptions; read-only mode for suspended organizations.

-- Platform-wide settings (one row): seller requisites printed on invoices, payment terms, grace period.
CREATE TABLE platform.settings (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  data        jsonb NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.settings (id, data) VALUES (true, '{"invoiceDueDays": 5, "graceDays": null, "seller": {}}');
CREATE TRIGGER trg_touch BEFORE UPDATE ON platform.settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE SEQUENCE platform.billing_invoice_seq;

CREATE TABLE platform.billing_invoices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  number       text NOT NULL UNIQUE,
  plan_id      uuid NOT NULL REFERENCES platform.plans,
  plan_name    text NOT NULL,                       -- as on the day of issue
  period       text NOT NULL CHECK (period IN ('month','year')),
  period_from  date NOT NULL,
  period_to    date NOT NULL CHECK (period_to >= period_from),
  amount       numeric(19,4) NOT NULL CHECK (amount > 0),
  currency     char(3) NOT NULL REFERENCES platform.currencies,
  status       text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','paid','canceled')),
  issued_on    date NOT NULL DEFAULT current_date,
  due_on       date NOT NULL,
  paid_on      date,
  note         text,                                -- payment reference entered by the platform owner
  created_by   uuid REFERENCES platform.users,
  paid_by      uuid REFERENCES platform.users,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (paid_on IS NOT NULL))
);
CREATE INDEX ON platform.billing_invoices (tenant_id, created_at DESC);
CREATE INDEX ON platform.billing_invoices (status, due_on);
CREATE TRIGGER trg_touch BEFORE UPDATE ON platform.billing_invoices FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- A paid invoice is final.
CREATE OR REPLACE FUNCTION platform.guard_billing_invoice() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'issued' THEN
    RAISE EXCEPTION 'billing invoice % is %, it cannot be changed', OLD.number, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_guard BEFORE UPDATE ON platform.billing_invoices FOR EACH ROW EXECUTE FUNCTION platform.guard_billing_invoice();

GRANT SELECT, UPDATE ON platform.settings TO crm_app;
GRANT SELECT, INSERT, UPDATE ON platform.billing_invoices TO crm_app;
GRANT USAGE ON SEQUENCE platform.billing_invoice_seq TO crm_app;

ALTER TABLE platform.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.settings FORCE ROW LEVEL SECURITY;
CREATE POLICY settings_read ON platform.settings FOR SELECT USING (true);
CREATE POLICY settings_admin_update ON platform.settings FOR UPDATE USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- An organization sees and issues its own invoices and may cancel an unpaid one; the platform admin does everything.
ALTER TABLE platform.billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.billing_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_own_read ON platform.billing_invoices FOR SELECT USING (tenant_id = app.current_tenant_id());
CREATE POLICY invoice_own_insert ON platform.billing_invoices FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id() AND status = 'issued');
CREATE POLICY invoice_own_cancel ON platform.billing_invoices FOR UPDATE
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id() AND status IN ('issued','canceled'));
CREATE POLICY invoice_admin ON platform.billing_invoices USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- Automatic actions (overdue checks) are logged without a user.
ALTER TABLE platform.admin_log ALTER COLUMN user_id DROP NOT NULL;
