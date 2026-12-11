-- =============================================================================
-- 0013 — Online payment of invoices: LiqPay and Monobank acquiring (stage 3.2).
-- An organization connects its own merchant account. A payment link is created for an invoice; the provider calls
-- andQ back and a successful payment becomes an ordinary payment of the invoice.
-- platform.online_payment_refs lets a callback find its organization before the tenant context is set.
-- =============================================================================

CREATE TABLE app.payment_providers (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('liqpay','monobank')),
  is_active   boolean NOT NULL DEFAULT true,
  is_test     boolean NOT NULL DEFAULT false,           -- LiqPay sandbox mode
  public_key  text CHECK (length(public_key) <= 200),   -- LiqPay public key
  secret_enc  bytea NOT NULL,                           -- LiqPay private key / Monobank token (AES-256-GCM)
  settings    jsonb NOT NULL DEFAULT '{}',              -- Monobank: cached public key for webhook signatures
  member_id   uuid NOT NULL,                            -- payments are recorded on behalf of this member
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.payment_providers FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.payment_providers TO crm_app;
SELECT app.enable_tenant_rls('app.payment_providers');

CREATE TABLE app.online_payments (
  tenant_id    uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),   -- also the order id sent to the provider
  invoice_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('liqpay','monobank')),
  amount       numeric(19,4) NOT NULL CHECK (amount > 0),
  currency     char(3) NOT NULL,
  status       text NOT NULL DEFAULT 'created' CHECK (status IN ('created','processing','success','failure','reversed','expired')),
  external_id  text CHECK (length(external_id) <= 100),  -- Monobank invoiceId / LiqPay payment_id
  page_url     text CHECK (length(page_url) <= 4000),
  payment_id   uuid,                                       -- the invoice payment recorded on success
  error        text CHECK (length(error) <= 500),
  last_event   jsonb,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments ON DELETE SET NULL (payment_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.online_payments (tenant_id, invoice_id, created_at DESC);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.online_payments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.online_payments TO crm_app;
SELECT app.enable_tenant_rls('app.online_payments');

CREATE TABLE platform.online_payment_refs (
  id         uuid PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, id) REFERENCES app.online_payments ON DELETE CASCADE
);
GRANT SELECT, INSERT ON platform.online_payment_refs TO crm_app;
ALTER TABLE platform.online_payment_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.online_payment_refs FORCE ROW LEVEL SECURITY;
CREATE POLICY online_payment_refs_lookup ON platform.online_payment_refs FOR SELECT USING (true);
CREATE POLICY online_payment_refs_insert ON platform.online_payment_refs FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id());

INSERT INTO platform.permissions (code, module, description) VALUES
  ('finance.provider.manage', 'finance', 'Connect online payment providers (LiqPay, Monobank)');
