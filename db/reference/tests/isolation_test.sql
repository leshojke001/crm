-- Проверка изоляции арендаторов и ключевых ограничений схемы.
-- Запуск: psql -v ON_ERROR_STOP=1 -f schema.sql && psql -f tests/isolation_test.sql
-- Каждая проверка печатает PASS/FAIL; итог — в последней строке.
\set QUIET on
SET client_min_messages = warning;

CREATE TEMP TABLE results (name text, ok boolean);
GRANT ALL ON results TO crm_app;

-- ---------- Данные (под владельцем схемы, RLS не мешает) ----------
INSERT INTO platform.currencies VALUES ('USD','US Dollar',2),('EUR','Euro',2),('UAH','Hryvnia',2);
INSERT INTO platform.permissions VALUES ('crm.deal.read','crm',null);
INSERT INTO platform.tenants (id, slug, name, base_currency) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','alpha','Alpha LLC','USD'),
  ('bbbbbbbb-0000-0000-0000-000000000002','beta','Beta GmbH','EUR');
INSERT INTO platform.users (id, email, full_name) VALUES
  ('11111111-0000-0000-0000-000000000001','ann@alpha.test','Ann'),
  ('22222222-0000-0000-0000-000000000002','bob@beta.test','Bob');
INSERT INTO app.members (tenant_id, id, user_id, status) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000a1','11111111-0000-0000-0000-000000000001','active'),
  ('bbbbbbbb-0000-0000-0000-000000000002','b0000000-0000-0000-0000-0000000000b1','22222222-0000-0000-0000-000000000002','active');
INSERT INTO app.companies (tenant_id, id, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000c1','Alpha client 1'),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000c2','Alpha client 2'),
  ('bbbbbbbb-0000-0000-0000-000000000002','b0000000-0000-0000-0000-0000000000c1','Beta client 1');
INSERT INTO app.pipelines (tenant_id, id, name) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000f1','Sales'),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000f2','Service');
INSERT INTO app.pipeline_stages (tenant_id, id, pipeline_id, name, sort_order) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000d1','a0000000-0000-0000-0000-0000000000f1','New',1),
  ('aaaaaaaa-0000-0000-0000-000000000001','a0000000-0000-0000-0000-0000000000d2','a0000000-0000-0000-0000-0000000000f2','Ticket',1);

-- ---------- Дальше — как приложение (роль без BYPASSRLS) ----------
SET ROLE crm_app;

-- 1. Без app.tenant_id не видно ничего
BEGIN;
INSERT INTO results SELECT '1. no tenant context -> 0 rows', count(*) = 0 FROM app.companies;
COMMIT;

-- 2. Alpha видит только свои 2 компании
BEGIN;
SET LOCAL app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO results SELECT '2. alpha sees only own companies', count(*) = 2 AND bool_and(name LIKE 'Alpha%') FROM app.companies;
INSERT INTO results SELECT '3. alpha cannot read beta by id', count(*) = 0 FROM app.companies WHERE id = 'b0000000-0000-0000-0000-0000000000c1';
INSERT INTO results SELECT '4. tenants table shows only self', count(*) = 1 FROM platform.tenants;
COMMIT;

-- 5. Вставка с чужим tenant_id отклоняется политикой WITH CHECK
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.companies (tenant_id, name) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','evil');
  INSERT INTO results VALUES ('5. insert into other tenant blocked', false);
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO results VALUES ('5. insert into other tenant blocked', true);
END $$;

-- 6. UPDATE/DELETE чужих строк не затрагивают ничего
BEGIN;
SET LOCAL app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
WITH u AS (UPDATE app.companies SET name = 'hacked' WHERE id = 'b0000000-0000-0000-0000-0000000000c1' RETURNING 1)
INSERT INTO results SELECT '6. update of other tenant row affects 0', count(*) = 0 FROM u;
COMMIT;

-- 7. Сделка Alpha не может ссылаться на компанию Beta (составной FK)
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.deals (tenant_id, title, pipeline_id, stage_id, currency, company_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','a0000000-0000-0000-0000-0000000000f1',
          'a0000000-0000-0000-0000-0000000000d1','USD','b0000000-0000-0000-0000-0000000000c1');
  INSERT INTO results VALUES ('7. cross-tenant FK rejected', false);
EXCEPTION WHEN foreign_key_violation THEN
  INSERT INTO results VALUES ('7. cross-tenant FK rejected', true);
END $$;

-- 8. Стадия должна принадлежать воронке сделки
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.deals (tenant_id, title, pipeline_id, stage_id, currency)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','a0000000-0000-0000-0000-0000000000f1',
          'a0000000-0000-0000-0000-0000000000d2','USD');
  INSERT INTO results VALUES ('8. stage from other pipeline rejected', false);
EXCEPTION WHEN foreign_key_violation THEN
  INSERT INTO results VALUES ('8. stage from other pipeline rejected', true);
END $$;

-- 9. Корректная сделка создаётся
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.deals (tenant_id, title, pipeline_id, stage_id, currency, company_id, amount)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Deal 1','a0000000-0000-0000-0000-0000000000f1',
          'a0000000-0000-0000-0000-0000000000d1','USD','a0000000-0000-0000-0000-0000000000c1', 1500);
  INSERT INTO results VALUES ('9. valid deal inserted', true);
EXCEPTION WHEN others THEN
  INSERT INTO results VALUES ('9. valid deal inserted: '||SQLERRM, false);
END $$;

-- 10. Журнал аудита: дописывать можно, править нельзя
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.audit_log (tenant_id, actor_type, action, entity_type)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','member','create','deal');
  UPDATE app.audit_log SET action = 'x';
  INSERT INTO results VALUES ('10. audit log is append-only', false);
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO results VALUES ('10. audit log is append-only', true);
END $$;

-- 11. До выбора организации пользователь видит только свои членства
BEGIN;
SET LOCAL app.user_id = '22222222-0000-0000-0000-000000000002';
INSERT INTO results SELECT '11. membership lookup shows own only', count(*) = 1 AND bool_and(tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') FROM app.members;
COMMIT;

-- 12. Приложение не может менять тарифы платформы
DO $$ BEGIN
  INSERT INTO platform.plans (code, name, currency) VALUES ('hack','hack','USD');
  INSERT INTO results VALUES ('12. app cannot write platform.plans', false);
EXCEPTION WHEN insufficient_privilege THEN
  INSERT INTO results VALUES ('12. app cannot write platform.plans', true);
END $$;

-- 13. Сумма оплаты не может превысить сумму счёта
DO $$ BEGIN
  PERFORM set_config('app.tenant_id','aaaaaaaa-0000-0000-0000-000000000001', true);
  INSERT INTO app.invoices (tenant_id, number, currency, company_id, total, amount_paid)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INV-1','USD','a0000000-0000-0000-0000-0000000000c1',100,150);
  INSERT INTO results VALUES ('13. overpaid invoice rejected', false);
EXCEPTION WHEN check_violation THEN
  INSERT INTO results VALUES ('13. overpaid invoice rejected', true);
END $$;

RESET ROLE;
\set QUIET off
SELECT CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name FROM results;
SELECT format('%s/%s passed', count(*) FILTER (WHERE ok), count(*)) AS summary FROM results;
