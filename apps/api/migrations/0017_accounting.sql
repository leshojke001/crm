-- =============================================================================
-- 0017 — Accounting core (stage 3.6a): chart of accounts (Ukrainian plan, наказ Мінфіну № 291) per legal entity,
-- double-entry journal, closed periods, trial balance.
-- Integrity is enforced by the database: debit = credit per entry (checked at commit), posted entries are immutable
-- (only a reversal entry), nothing changes in a closed month.
-- =============================================================================

CREATE TABLE platform.coa_templates (
  country_code char(2) NOT NULL,
  code         text NOT NULL,
  parent_code  text,
  kind         text NOT NULL CHECK (kind IN ('active','passive','active_passive','off_balance')),
  name         jsonb NOT NULL,                               -- {"uk": "...", "en": "..."}
  PRIMARY KEY (country_code, code)
);
GRANT SELECT ON platform.coa_templates TO crm_app;

INSERT INTO platform.coa_templates (country_code, code, parent_code, kind, name) VALUES
  ('UA', '10', NULL, 'active', jsonb_build_object('uk', 'Основні засоби', 'en', 'Fixed assets')),
  ('UA', '101', '10', 'active', jsonb_build_object('uk', 'Земельні ділянки', 'en', 'Land')),
  ('UA', '103', '10', 'active', jsonb_build_object('uk', 'Будинки та споруди', 'en', 'Buildings and structures')),
  ('UA', '104', '10', 'active', jsonb_build_object('uk', 'Машини та обладнання', 'en', 'Machinery and equipment')),
  ('UA', '105', '10', 'active', jsonb_build_object('uk', 'Транспортні засоби', 'en', 'Vehicles')),
  ('UA', '106', '10', 'active', jsonb_build_object('uk', 'Інструменти, прилади та інвентар', 'en', 'Tools, instruments and fixtures')),
  ('UA', '109', '10', 'active', jsonb_build_object('uk', 'Інші основні засоби', 'en', 'Other fixed assets')),
  ('UA', '11', NULL, 'active', jsonb_build_object('uk', 'Інші необоротні матеріальні активи', 'en', 'Other non-current tangible assets')),
  ('UA', '112', '11', 'active', jsonb_build_object('uk', 'Малоцінні необоротні матеріальні активи', 'en', 'Low-value non-current assets')),
  ('UA', '117', '11', 'active', jsonb_build_object('uk', 'Інші необоротні матеріальні активи', 'en', 'Other non-current tangible assets')),
  ('UA', '12', NULL, 'active', jsonb_build_object('uk', 'Нематеріальні активи', 'en', 'Intangible assets')),
  ('UA', '125', '12', 'active', jsonb_build_object('uk', 'Авторське право та суміжні з ним права', 'en', 'Copyright and related rights')),
  ('UA', '127', '12', 'active', jsonb_build_object('uk', 'Інші нематеріальні активи', 'en', 'Other intangible assets')),
  ('UA', '13', NULL, 'passive', jsonb_build_object('uk', 'Знос (амортизація) необоротних активів', 'en', 'Depreciation and amortization')),
  ('UA', '131', '13', 'passive', jsonb_build_object('uk', 'Знос основних засобів', 'en', 'Depreciation of fixed assets')),
  ('UA', '132', '13', 'passive', jsonb_build_object('uk', 'Знос інших необоротних матеріальних активів', 'en', 'Depreciation of other non-current assets')),
  ('UA', '133', '13', 'passive', jsonb_build_object('uk', 'Накопичена амортизація нематеріальних активів', 'en', 'Accumulated amortization of intangibles')),
  ('UA', '15', NULL, 'active', jsonb_build_object('uk', 'Капітальні інвестиції', 'en', 'Capital investments')),
  ('UA', '152', '15', 'active', jsonb_build_object('uk', 'Придбання (виготовлення) основних засобів', 'en', 'Acquisition of fixed assets')),
  ('UA', '153', '15', 'active', jsonb_build_object('uk', 'Придбання (виготовлення) інших необоротних матеріальних активів', 'en', 'Acquisition of other non-current assets')),
  ('UA', '154', '15', 'active', jsonb_build_object('uk', 'Придбання (створення) нематеріальних активів', 'en', 'Acquisition of intangible assets')),
  ('UA', '20', NULL, 'active', jsonb_build_object('uk', 'Виробничі запаси', 'en', 'Production inventories')),
  ('UA', '201', '20', 'active', jsonb_build_object('uk', 'Сировина й матеріали', 'en', 'Raw materials')),
  ('UA', '203', '20', 'active', jsonb_build_object('uk', 'Паливо', 'en', 'Fuel')),
  ('UA', '204', '20', 'active', jsonb_build_object('uk', 'Тара й тарні матеріали', 'en', 'Packaging')),
  ('UA', '207', '20', 'active', jsonb_build_object('uk', 'Запасні частини', 'en', 'Spare parts')),
  ('UA', '209', '20', 'active', jsonb_build_object('uk', 'Інші матеріали', 'en', 'Other materials')),
  ('UA', '22', NULL, 'active', jsonb_build_object('uk', 'Малоцінні та швидкозношувані предмети', 'en', 'Low-value items')),
  ('UA', '23', NULL, 'active', jsonb_build_object('uk', 'Виробництво', 'en', 'Work in progress')),
  ('UA', '26', NULL, 'active', jsonb_build_object('uk', 'Готова продукція', 'en', 'Finished goods')),
  ('UA', '28', NULL, 'active', jsonb_build_object('uk', 'Товари', 'en', 'Goods')),
  ('UA', '281', '28', 'active', jsonb_build_object('uk', 'Товари на складі', 'en', 'Goods in warehouse')),
  ('UA', '282', '28', 'active', jsonb_build_object('uk', 'Товари в торгівлі', 'en', 'Goods in retail')),
  ('UA', '285', '28', 'passive', jsonb_build_object('uk', 'Торгова націнка', 'en', 'Trade markup')),
  ('UA', '30', NULL, 'active', jsonb_build_object('uk', 'Готівка', 'en', 'Cash')),
  ('UA', '301', '30', 'active', jsonb_build_object('uk', 'Готівка в національній валюті', 'en', 'Cash in national currency')),
  ('UA', '302', '30', 'active', jsonb_build_object('uk', 'Готівка в іноземній валюті', 'en', 'Cash in foreign currency')),
  ('UA', '31', NULL, 'active', jsonb_build_object('uk', 'Рахунки в банках', 'en', 'Bank accounts')),
  ('UA', '311', '31', 'active', jsonb_build_object('uk', 'Поточні рахунки в національній валюті', 'en', 'Current accounts in national currency')),
  ('UA', '312', '31', 'active', jsonb_build_object('uk', 'Поточні рахунки в іноземній валюті', 'en', 'Current accounts in foreign currency')),
  ('UA', '33', NULL, 'active', jsonb_build_object('uk', 'Інші кошти', 'en', 'Other funds')),
  ('UA', '333', '33', 'active', jsonb_build_object('uk', 'Грошові документи', 'en', 'Monetary documents')),
  ('UA', '334', '33', 'active', jsonb_build_object('uk', 'Грошові кошти в дорозі', 'en', 'Cash in transit')),
  ('UA', '36', NULL, 'active_passive', jsonb_build_object('uk', 'Розрахунки з покупцями та замовниками', 'en', 'Receivables from customers')),
  ('UA', '361', '36', 'active_passive', jsonb_build_object('uk', 'Розрахунки з вітчизняними покупцями', 'en', 'Domestic customers')),
  ('UA', '362', '36', 'active_passive', jsonb_build_object('uk', 'Розрахунки з іноземними покупцями', 'en', 'Foreign customers')),
  ('UA', '37', NULL, 'active_passive', jsonb_build_object('uk', 'Розрахунки з різними дебіторами', 'en', 'Other receivables')),
  ('UA', '371', '37', 'active_passive', jsonb_build_object('uk', 'Розрахунки за виданими авансами', 'en', 'Advances paid')),
  ('UA', '372', '37', 'active_passive', jsonb_build_object('uk', 'Розрахунки з підзвітними особами', 'en', 'Accountable persons')),
  ('UA', '377', '37', 'active_passive', jsonb_build_object('uk', 'Розрахунки з іншими дебіторами', 'en', 'Other debtors')),
  ('UA', '38', NULL, 'passive', jsonb_build_object('uk', 'Резерв сумнівних боргів', 'en', 'Allowance for doubtful debts')),
  ('UA', '39', NULL, 'active', jsonb_build_object('uk', 'Витрати майбутніх періодів', 'en', 'Prepaid expenses')),
  ('UA', '40', NULL, 'passive', jsonb_build_object('uk', 'Зареєстрований (пайовий) капітал', 'en', 'Registered capital')),
  ('UA', '44', NULL, 'active_passive', jsonb_build_object('uk', 'Нерозподілені прибутки (непокриті збитки)', 'en', 'Retained earnings')),
  ('UA', '441', '44', 'passive', jsonb_build_object('uk', 'Прибуток нерозподілений', 'en', 'Retained profit')),
  ('UA', '442', '44', 'active', jsonb_build_object('uk', 'Непокриті збитки', 'en', 'Uncovered losses')),
  ('UA', '443', '44', 'active', jsonb_build_object('uk', 'Прибуток, використаний у звітному періоді', 'en', 'Profit used in the period')),
  ('UA', '47', NULL, 'passive', jsonb_build_object('uk', 'Забезпечення майбутніх витрат і платежів', 'en', 'Provisions')),
  ('UA', '471', '47', 'passive', jsonb_build_object('uk', 'Забезпечення виплат відпусток', 'en', 'Vacation provision')),
  ('UA', '50', NULL, 'passive', jsonb_build_object('uk', 'Довгострокові позики', 'en', 'Long-term loans')),
  ('UA', '501', '50', 'passive', jsonb_build_object('uk', 'Довгострокові кредити банків у національній валюті', 'en', 'Long-term bank loans in national currency')),
  ('UA', '55', NULL, 'passive', jsonb_build_object('uk', 'Інші довгострокові зобовʼязання', 'en', 'Other long-term liabilities')),
  ('UA', '60', NULL, 'passive', jsonb_build_object('uk', 'Короткострокові позики', 'en', 'Short-term loans')),
  ('UA', '601', '60', 'passive', jsonb_build_object('uk', 'Короткострокові кредити банків у національній валюті', 'en', 'Short-term bank loans in national currency')),
  ('UA', '63', NULL, 'active_passive', jsonb_build_object('uk', 'Розрахунки з постачальниками та підрядниками', 'en', 'Payables to suppliers')),
  ('UA', '631', '63', 'active_passive', jsonb_build_object('uk', 'Розрахунки з вітчизняними постачальниками', 'en', 'Domestic suppliers')),
  ('UA', '632', '63', 'active_passive', jsonb_build_object('uk', 'Розрахунки з іноземними постачальниками', 'en', 'Foreign suppliers')),
  ('UA', '64', NULL, 'active_passive', jsonb_build_object('uk', 'Розрахунки за податками й платежами', 'en', 'Taxes and payments')),
  ('UA', '641', '64', 'active_passive', jsonb_build_object('uk', 'Розрахунки за податками', 'en', 'Taxes')),
  ('UA', '642', '64', 'active_passive', jsonb_build_object('uk', 'Розрахунки за обовʼязковими платежами', 'en', 'Mandatory payments')),
  ('UA', '643', '64', 'active_passive', jsonb_build_object('uk', 'Податкові зобовʼязання', 'en', 'Tax liabilities (VAT)')),
  ('UA', '644', '64', 'active_passive', jsonb_build_object('uk', 'Податковий кредит', 'en', 'Tax credit (VAT)')),
  ('UA', '65', NULL, 'passive', jsonb_build_object('uk', 'Розрахунки за страхуванням', 'en', 'Social insurance')),
  ('UA', '651', '65', 'passive', jsonb_build_object('uk', 'Розрахунки за єдиним соціальним внеском', 'en', 'Single social contribution (ЄСВ)')),
  ('UA', '66', NULL, 'passive', jsonb_build_object('uk', 'Розрахунки за виплатами працівникам', 'en', 'Payables to employees')),
  ('UA', '661', '66', 'passive', jsonb_build_object('uk', 'Розрахунки за заробітною платою', 'en', 'Salaries')),
  ('UA', '68', NULL, 'active_passive', jsonb_build_object('uk', 'Розрахунки за іншими операціями', 'en', 'Other settlements')),
  ('UA', '681', '68', 'active_passive', jsonb_build_object('uk', 'Розрахунки за авансами одержаними', 'en', 'Advances received')),
  ('UA', '685', '68', 'active_passive', jsonb_build_object('uk', 'Розрахунки з іншими кредиторами', 'en', 'Other creditors')),
  ('UA', '70', NULL, 'passive', jsonb_build_object('uk', 'Доходи від реалізації', 'en', 'Sales revenue')),
  ('UA', '701', '70', 'passive', jsonb_build_object('uk', 'Дохід від реалізації готової продукції', 'en', 'Revenue from finished goods')),
  ('UA', '702', '70', 'passive', jsonb_build_object('uk', 'Дохід від реалізації товарів', 'en', 'Revenue from goods')),
  ('UA', '703', '70', 'passive', jsonb_build_object('uk', 'Дохід від реалізації робіт і послуг', 'en', 'Revenue from services')),
  ('UA', '704', '70', 'active', jsonb_build_object('uk', 'Вирахування з доходу', 'en', 'Deductions from revenue')),
  ('UA', '71', NULL, 'passive', jsonb_build_object('uk', 'Інший операційний дохід', 'en', 'Other operating income')),
  ('UA', '714', '71', 'passive', jsonb_build_object('uk', 'Дохід від операційної курсової різниці', 'en', 'Operating exchange gains')),
  ('UA', '719', '71', 'passive', jsonb_build_object('uk', 'Інші доходи від операційної діяльності', 'en', 'Other operating income')),
  ('UA', '73', NULL, 'passive', jsonb_build_object('uk', 'Інші фінансові доходи', 'en', 'Other financial income')),
  ('UA', '74', NULL, 'passive', jsonb_build_object('uk', 'Інші доходи', 'en', 'Other income')),
  ('UA', '746', '74', 'passive', jsonb_build_object('uk', 'Інші доходи', 'en', 'Other income')),
  ('UA', '79', NULL, 'active_passive', jsonb_build_object('uk', 'Фінансові результати', 'en', 'Financial results')),
  ('UA', '791', '79', 'active_passive', jsonb_build_object('uk', 'Результат операційної діяльності', 'en', 'Operating result')),
  ('UA', '792', '79', 'active_passive', jsonb_build_object('uk', 'Результат фінансових операцій', 'en', 'Financial result')),
  ('UA', '793', '79', 'active_passive', jsonb_build_object('uk', 'Результат іншої діяльності', 'en', 'Other result')),
  ('UA', '90', NULL, 'active', jsonb_build_object('uk', 'Собівартість реалізації', 'en', 'Cost of sales')),
  ('UA', '901', '90', 'active', jsonb_build_object('uk', 'Собівартість реалізованої готової продукції', 'en', 'Cost of finished goods sold')),
  ('UA', '902', '90', 'active', jsonb_build_object('uk', 'Собівартість реалізованих товарів', 'en', 'Cost of goods sold')),
  ('UA', '903', '90', 'active', jsonb_build_object('uk', 'Собівартість реалізованих робіт і послуг', 'en', 'Cost of services')),
  ('UA', '92', NULL, 'active', jsonb_build_object('uk', 'Адміністративні витрати', 'en', 'Administrative expenses')),
  ('UA', '93', NULL, 'active', jsonb_build_object('uk', 'Витрати на збут', 'en', 'Selling expenses')),
  ('UA', '94', NULL, 'active', jsonb_build_object('uk', 'Інші витрати операційної діяльності', 'en', 'Other operating expenses')),
  ('UA', '942', '94', 'active', jsonb_build_object('uk', 'Втрати від операційної курсової різниці', 'en', 'Operating exchange losses')),
  ('UA', '949', '94', 'active', jsonb_build_object('uk', 'Інші витрати операційної діяльності', 'en', 'Other operating expenses')),
  ('UA', '95', NULL, 'active', jsonb_build_object('uk', 'Фінансові витрати', 'en', 'Financial expenses')),
  ('UA', '951', '95', 'active', jsonb_build_object('uk', 'Відсотки за кредит', 'en', 'Interest on loans')),
  ('UA', '97', NULL, 'active', jsonb_build_object('uk', 'Інші витрати', 'en', 'Other expenses')),
  ('UA', '977', '97', 'active', jsonb_build_object('uk', 'Інші витрати діяльності', 'en', 'Other expenses')),
  ('UA', '98', NULL, 'active', jsonb_build_object('uk', 'Податок на прибуток', 'en', 'Income tax')),
  ('UA', '02', NULL, 'off_balance', jsonb_build_object('uk', 'Активи на відповідальному зберіганні', 'en', 'Assets held in custody'));

-- Chart of accounts of a legal entity: copied from the template when accounting is turned on; sub-accounts can be added.
CREATE TABLE app.accounts (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  code            text NOT NULL CHECK (code ~ '^[0-9]{2,3}(\.[0-9]{1,4})?$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  name_en         text CHECK (length(name_en) <= 200),
  parent_id       uuid,
  kind            text NOT NULL CHECK (kind IN ('active','passive','active_passive','off_balance')),
  is_postable     boolean NOT NULL DEFAULT true,               -- a group account (has sub-accounts) takes no lines
  is_system       boolean NOT NULL DEFAULT false,              -- from the template: code and kind stay
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code),
  UNIQUE (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.accounts
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.accounts FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE ON app.accounts TO crm_app;
SELECT app.enable_tenant_rls('app.accounts');

CREATE TABLE app.fiscal_periods (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  legal_entity_id uuid NOT NULL,
  period_month    date NOT NULL CHECK (extract(day FROM period_month) = 1),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by       uuid,
  closed_at       timestamptz,
  PRIMARY KEY (tenant_id, legal_entity_id, period_month),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES app.members ON DELETE SET NULL (closed_by)
);
GRANT SELECT, INSERT, UPDATE ON app.fiscal_periods TO crm_app;
SELECT app.enable_tenant_rls('app.fiscal_periods');

CREATE TABLE app.journal_entries (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  number          int NOT NULL,
  entry_date      date NOT NULL,
  description     text NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  source_type     text NOT NULL DEFAULT 'manual' CHECK (length(source_type) <= 40),   -- manual, invoice, payment, ...
  source_id       uuid,
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  reversal_of_id  uuid,
  total           numeric(19,2) NOT NULL CHECK (total > 0),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, number),
  UNIQUE (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, reversal_of_id) REFERENCES app.journal_entries,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.journal_entries (tenant_id, legal_entity_id, entry_date DESC);
CREATE INDEX ON app.journal_entries (tenant_id, source_type, source_id);
CREATE UNIQUE INDEX journal_one_reversal ON app.journal_entries (tenant_id, reversal_of_id) WHERE reversal_of_id IS NOT NULL;
GRANT SELECT, INSERT, UPDATE ON app.journal_entries TO crm_app;
SELECT app.enable_tenant_rls('app.journal_entries');

-- One line = one side (debit or credit) of the entry, in the legal entity's currency.
CREATE TABLE app.journal_lines (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  entry_id        uuid NOT NULL,
  legal_entity_id uuid NOT NULL,
  account_id      uuid NOT NULL,
  debit           numeric(19,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit          numeric(19,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  company_id      uuid,                                       -- analytics: counterparty
  memo            text CHECK (length(memo) <= 300),
  PRIMARY KEY (tenant_id, id),
  CHECK ((debit > 0) <> (credit > 0)),
  FOREIGN KEY (tenant_id, legal_entity_id, entry_id) REFERENCES app.journal_entries (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id, account_id) REFERENCES app.accounts (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies
);
CREATE INDEX ON app.journal_lines (tenant_id, entry_id);
CREATE INDEX ON app.journal_lines (tenant_id, account_id);
CREATE INDEX ON app.journal_lines (tenant_id, company_id) WHERE company_id IS NOT NULL;
GRANT SELECT, INSERT ON app.journal_lines TO crm_app;
SELECT app.enable_tenant_rls('app.journal_lines');

-- Debit = credit for every entry, checked when the transaction commits.
CREATE FUNCTION app.check_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; eid uuid; tid uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_lines' THEN eid := NEW.entry_id; tid := NEW.tenant_id; ELSE eid := NEW.id; tid := NEW.tenant_id; END IF;
  SELECT COALESCE(sum(debit), 0), COALESCE(sum(credit), 0) INTO d, c FROM app.journal_lines WHERE tenant_id = tid AND entry_id = eid;
  IF d <> c OR d = 0 THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debit % <> credit %', eid, d, c USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME = 'journal_entries' THEN
    IF d <> (SELECT total FROM app.journal_entries WHERE tenant_id = tid AND id = eid) THEN
      RAISE EXCEPTION 'journal entry % total does not match its lines (%)', eid, d USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_lines_balanced AFTER INSERT ON app.journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_entry_balanced();
CREATE CONSTRAINT TRIGGER trg_entry_balanced AFTER INSERT ON app.journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_entry_balanced();

-- Posted entries are immutable (only status posted → reversed); nothing is written into a closed month.
CREATE FUNCTION app.guard_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NOT (OLD.status = 'posted' AND NEW.status = 'reversed' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status')) THEN
        RAISE EXCEPTION 'journal entry % is immutable; create a reversal instead', OLD.id USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      RETURN NEW;   -- marking as reversed is allowed in a closed month: the reversal itself goes into an open one
    END IF;
    e := NEW;
  ELSE
    SELECT je.* INTO e FROM app.journal_entries je WHERE je.tenant_id = NEW.tenant_id AND je.id = NEW.entry_id;
  END IF;
  IF EXISTS (SELECT 1 FROM app.fiscal_periods p WHERE p.tenant_id = e.tenant_id AND p.legal_entity_id = e.legal_entity_id
              AND p.period_month = date_trunc('month', e.entry_date)::date AND p.status = 'closed') THEN
    RAISE EXCEPTION 'period % is closed', date_trunc('month', e.entry_date)::date USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_guard_entries BEFORE INSERT OR UPDATE ON app.journal_entries FOR EACH ROW EXECUTE FUNCTION app.guard_journal();
CREATE TRIGGER trg_guard_lines BEFORE INSERT ON app.journal_lines FOR EACH ROW EXECUTE FUNCTION app.guard_journal();

INSERT INTO platform.permissions (code, module, description) VALUES
  ('accounting.journal.read', 'accounting', 'View the chart of accounts, journal and accounting reports'),
  ('accounting.journal.manage', 'accounting', 'Turn on accounting, edit the chart of accounts, post and reverse entries'),
  ('accounting.period.manage', 'accounting', 'Close and reopen accounting periods');
