-- =============================================================================
-- 0018 — Automatic postings (stage 3.6b): sales documents become journal entries of the legal entity.
--   shipment of an order → Дт 361 Кт 702/703 (revenue incl. VAT), Дт 702/703 Кт 641 (VAT), Дт 902 Кт 281 (cost)
--   payment received     → Дт 311/301 Кт 361;   refund paid → Дт 361 Кт 311/301
--   customer return      → the sale lines reversed in proportion, goods back: Дт 281 Кт 902
-- A document is posted once (unique source); a deleted payment gets a reversal.
-- =============================================================================

CREATE TABLE app.posting_settings (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  is_enabled      boolean NOT NULL DEFAULT false,
  start_date      date NOT NULL,                       -- documents before it are not posted
  accounts        jsonb NOT NULL,                      -- {receivable:'361', revenueGoods:'702', ...} account codes
  last_error      text CHECK (length(last_error) <= 500),
  last_error_at   timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, legal_entity_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.posting_settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE ON app.posting_settings TO crm_app;
SELECT app.enable_tenant_rls('app.posting_settings');

-- One automatic entry per source document (reversals carry the same source and are excluded).
CREATE UNIQUE INDEX journal_one_per_source ON app.journal_entries (tenant_id, source_type, source_id)
  WHERE source_id IS NOT NULL AND reversal_of_id IS NULL AND source_type <> 'manual';
