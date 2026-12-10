-- Тесты v0.2: бухучёт, реквизиты Украины, партии/серийные номера, баланс за SMS.
-- Запуск после schema.sql и tests/isolation_test.sql (использует их данные tenant Alpha).
\set QUIET on
SET client_min_messages = warning;
CREATE TEMP TABLE r2 (name text, ok boolean);
GRANT ALL ON r2 TO crm_app;

-- Данные под владельцем
INSERT INTO platform.tenant_balances (tenant_id, currency, balance, overdraft_limit)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','UAH',10,0);
INSERT INTO app.legal_entities (tenant_id, id, name, currency, vat_payer, edrpou, vat_ipn, is_default) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000e1','ТОВ «Альфа»','UAH',true,'12345678','123456789012',true);
INSERT INTO app.accounts (tenant_id, id, legal_entity_id, code, name, kind) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000361','a0000000-0000-0000-0000-0000000000e1','361','{"uk":"Розрахунки з покупцями"}','active_passive'),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000701','a0000000-0000-0000-0000-0000000000e1','701','{"uk":"Дохід від реалізації"}','passive'),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000641','a0000000-0000-0000-0000-0000000000e1','641','{"uk":"Розрахунки за податками (ПДВ)"}','active_passive');
INSERT INTO app.fiscal_periods VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000e1','2026-11-01','closed',null,now());
INSERT INTO app.warehouses (tenant_id, id, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000a5','Склад Київ');
INSERT INTO app.products (tenant_id, id, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000b1','{"uk":"Ліки"}'),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000b2','{"uk":"Телефон"}');
INSERT INTO app.product_variants (tenant_id, id, product_id, sku, currency, tracking) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000b1','a0000000-0000-0000-0000-0000000000b1','MED-1','UAH','lot'),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000b2','a0000000-0000-0000-0000-0000000000b2','PH-1','UAH','serial');
INSERT INTO app.inventory_lots (tenant_id, id, variant_id, lot_number, expires_on) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000c9','a0000000-0000-0000-0000-0000000000b1','L-2026-01','2027-06-01');

SET ROLE crm_app;

-- 1. Сбалансированная проводка 361/701 + 701/641 проходит
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.journal_entries (tenant_id, id, legal_entity_id, number, entry_date, source_type)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de01','a0000000-0000-0000-0000-0000000000e1','JE-1','2026-12-10','manual');
  INSERT INTO app.journal_lines (tenant_id, entry_id, legal_entity_id, account_id, debit, credit) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de01','a0000000-0000-0000-0000-0000000000e1','a0000000-0000-0000-0000-000000000361',1200,0),
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de01','a0000000-0000-0000-0000-0000000000e1','a0000000-0000-0000-0000-000000000701',0,1200),
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de01','a0000000-0000-0000-0000-0000000000e1','a0000000-0000-0000-0000-000000000701',200,0),
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de01','a0000000-0000-0000-0000-0000000000e1','a0000000-0000-0000-0000-000000000641',0,200);
  SET CONSTRAINTS ALL IMMEDIATE;
  INSERT INTO r2 VALUES ('1. balanced journal entry accepted', true);
EXCEPTION WHEN others THEN INSERT INTO r2 VALUES ('1. balanced journal entry accepted: '||SQLERRM, false);
END $$;

-- 2. Несбалансированная операция отклоняется при фиксации
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.journal_entries (tenant_id, id, legal_entity_id, number, entry_date)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de02','a0000000-0000-0000-0000-0000000000e1','JE-2','2026-12-10');
  INSERT INTO app.journal_lines (tenant_id, entry_id, legal_entity_id, account_id, debit) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-00000000de02','a0000000-0000-0000-0000-0000000000e1','a0000000-0000-0000-0000-000000000361',500);
  SET CONSTRAINTS ALL IMMEDIATE;
  INSERT INTO r2 VALUES ('2. unbalanced entry rejected', false);
EXCEPTION WHEN check_violation THEN INSERT INTO r2 VALUES ('2. unbalanced entry rejected', true);
END $$;

-- 3. Проводка в закрытом периоде (ноябрь) отклоняется
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.journal_entries (tenant_id, legal_entity_id, number, entry_date)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000e1','JE-3','2026-11-15');
  INSERT INTO r2 VALUES ('3. closed period rejected', false);
EXCEPTION WHEN integrity_constraint_violation THEN INSERT INTO r2 VALUES ('3. closed period rejected', true);
END $$;

-- 4. Проведённую операцию нельзя изменить
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  UPDATE app.journal_lines SET debit = 1300 WHERE entry_id = 'a0000000-0000-0000-0000-00000000de01' AND debit = 1200;
  INSERT INTO r2 VALUES ('4. posted entry immutable', false);
EXCEPTION WHEN integrity_constraint_violation THEN INSERT INTO r2 VALUES ('4. posted entry immutable', true);
END $$;

-- 5. Но её можно пометить сторнированной (изменение откатываем, чтобы не мешать тесту 6)
DO $$
DECLARE ok boolean := false; msg text := '';
BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  BEGIN
    UPDATE app.journal_entries SET status = 'reversed' WHERE id = 'a0000000-0000-0000-0000-00000000de01';
    ok := FOUND;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rollback';
  EXCEPTION WHEN raise_exception THEN NULL;
    WHEN others THEN msg := ': '||SQLERRM;
  END;
  INSERT INTO r2 VALUES ('5. posted entry can be marked reversed'||msg, ok);
END $$;

-- 6. Оборотно-сальдовая ведомость: обороты Дт = Кт
BEGIN;
SET LOCAL app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO r2 SELECT '6. trial balance debit = credit', sum(debit_turnover) = sum(credit_turnover) AND sum(debit_turnover) = 1400 FROM app.v_trial_balance;
COMMIT;

-- 7. ЄДРПОУ неверного формата отклоняется
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  UPDATE app.companies SET edrpou = '12AB' WHERE id = 'a0000000-0000-0000-0000-0000000000c1';
  INSERT INTO r2 VALUES ('7. bad EDRPOU rejected', false);
EXCEPTION WHEN check_violation THEN INSERT INTO r2 VALUES ('7. bad EDRPOU rejected', true);
END $$;

-- 8. Партия другого товара в движении склада отклоняется
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.stock_movements (tenant_id, warehouse_id, variant_id, qty, reason, lot_id) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000a5','a0000000-0000-0000-0000-0000000000b2',1,'purchase','a0000000-0000-0000-0000-0000000000c9');
  INSERT INTO r2 VALUES ('8. lot of other product rejected', false);
EXCEPTION WHEN foreign_key_violation THEN INSERT INTO r2 VALUES ('8. lot of other product rejected', true);
END $$;

-- 9. Серийный номер уникален в рамках товара, движение по серийнику = 1 шт.
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.serial_numbers (tenant_id, id, variant_id, serial, warehouse_id) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000005e1','a0000000-0000-0000-0000-0000000000b2','IMEI-001','a0000000-0000-0000-0000-0000000000a5');
  INSERT INTO app.stock_movements (tenant_id, warehouse_id, variant_id, qty, reason, serial_id) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000a5','a0000000-0000-0000-0000-0000000000b2',2,'purchase','a0000000-0000-0000-0000-0000000005e1');
  INSERT INTO r2 VALUES ('9. serial movement qty must be 1', false);
EXCEPTION WHEN check_violation THEN INSERT INTO r2 VALUES ('9. serial movement qty must be 1', true);
END $$;

-- 10. Проданный серийник не может числиться на складе
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.serial_numbers (tenant_id, variant_id, serial, status, warehouse_id) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000b2','IMEI-002','sold','a0000000-0000-0000-0000-0000000000a5');
  INSERT INTO r2 VALUES ('10. sold serial not in warehouse', false);
EXCEPTION WHEN check_violation THEN INSERT INTO r2 VALUES ('10. sold serial not in warehouse', true);
END $$;

-- 11. Резерв по партии не больше остатка
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.stock_lot_levels (tenant_id, warehouse_id, variant_id, lot_id, on_hand, reserved) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000a5','a0000000-0000-0000-0000-0000000000b1','a0000000-0000-0000-0000-0000000000c9',5,6);
  INSERT INTO r2 VALUES ('11. lot reserve <= on hand', false);
EXCEPTION WHEN check_violation THEN INSERT INTO r2 VALUES ('11. lot reserve <= on hand', true);
END $$;

-- 12. Приложение не может само себе пополнить баланс
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  UPDATE platform.tenant_balances SET balance = 1000000;
  INSERT INTO r2 VALUES ('12. app cannot change own balance', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r2 VALUES ('12. app cannot change own balance', true);
END $$;

RESET ROLE;

-- 13. Сервис биллинга: списание за SMS ниже нуля (без овердрафта) отклоняется
DO $$ BEGIN
  UPDATE platform.tenant_balances SET balance = balance - 12.5
   WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  INSERT INTO r2 VALUES ('13. SMS charge beyond balance rejected', false);
EXCEPTION WHEN check_violation THEN INSERT INTO r2 VALUES ('13. SMS charge beyond balance rejected', true);
END $$;

\set QUIET off
SELECT CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name FROM r2;
SELECT format('%s/%s passed', count(*) FILTER (WHERE ok), count(*)) AS summary FROM r2;
