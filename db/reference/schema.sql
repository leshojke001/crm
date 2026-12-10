-- =============================================================================
-- Universal CRM/ERP — схема БД, версия 0.3 (v0.2 + кадры и зарплата, основные средства, обмен с BAS/1С)
-- СУБД: PostgreSQL 16+
--
-- Принципы:
--   * Одна БД, общие таблицы, колонка tenant_id в каждой таблице арендатора.
--   * PRIMARY KEY (tenant_id, id) у всех таблиц арендатора; все внешние ключи
--     составные (tenant_id, xxx_id) — сослаться на запись чужой организации
--     физически невозможно, даже при ошибке в коде.
--   * Row Level Security (FORCE) по current_setting('app.tenant_id') —
--     второй, независимый уровень изоляции (см. конец файла).
--   * id — UUID (в приложении генерируется UUIDv7 для упорядоченности;
--     DEFAULT gen_random_uuid() — запасной вариант).
--   * Деньги — numeric(19,4) + код валюты ISO 4217 рядом с суммой.
--   * Статусы — text + CHECK (проще миграции, чем PG ENUM).
--   * Мягкое удаление (deleted_at) у бизнес-сущностей, которые видит пользователь.
--   * Пользовательские поля — jsonb custom_fields + описания в custom_field_definitions.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE SCHEMA IF NOT EXISTS platform;  -- глобальные данные SaaS (без tenant_id)
CREATE SCHEMA IF NOT EXISTS app;       -- данные арендаторов (всё с tenant_id + RLS)

-- -----------------------------------------------------------------------------
-- Вспомогательное: текущий арендатор и updated_at
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- =============================================================================
-- 1. PLATFORM — глобальные справочники, тарифы, арендаторы, учётные записи
-- =============================================================================

CREATE TABLE platform.currencies (
  code        char(3) PRIMARY KEY,               -- ISO 4217
  name        text NOT NULL,
  minor_units smallint NOT NULL DEFAULT 2
);

CREATE TABLE platform.exchange_rates (
  base_code   char(3) NOT NULL REFERENCES platform.currencies,
  quote_code  char(3) NOT NULL REFERENCES platform.currencies,
  rate_date   date NOT NULL,
  rate        numeric(20,10) NOT NULL CHECK (rate > 0),
  source      text NOT NULL DEFAULT 'ecb',
  PRIMARY KEY (base_code, quote_code, rate_date)
);

-- Каталог разрешений, которые знает код. Роли арендаторов ссылаются на него.
CREATE TABLE platform.permissions (
  code        text PRIMARY KEY,                  -- 'crm.deal.read', 'finance.invoice.approve'
  module      text NOT NULL,                     -- 'crm','b2b','commerce','finance',...
  description text
);

-- Модули продукта (включаются тарифом / настройкой организации)
CREATE TABLE platform.modules (
  code        text PRIMARY KEY,                  -- 'crm','b2b','commerce','inventory','finance','logistics','automation','analytics'
  name        text NOT NULL
);

CREATE TABLE platform.plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,          -- 'free','start','pro','enterprise'
  name            text NOT NULL,
  is_public       boolean NOT NULL DEFAULT true,
  price_monthly   numeric(19,4) NOT NULL DEFAULT 0,
  price_yearly    numeric(19,4) NOT NULL DEFAULT 0,
  currency        char(3) NOT NULL REFERENCES platform.currencies,
  limits          jsonb NOT NULL DEFAULT '{}',   -- {"users":10,"storage_gb":5,"api_calls_day":10000}
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.plan_modules (
  plan_id     uuid NOT NULL REFERENCES platform.plans ON DELETE CASCADE,
  module_code text NOT NULL REFERENCES platform.modules,
  PRIMARY KEY (plan_id, module_code)
);

-- Организация = арендатор
CREATE TABLE platform.tenants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            citext NOT NULL UNIQUE,        -- поддомен: acme.crm.example
  name            text NOT NULL,
  status          text NOT NULL DEFAULT 'trial'
                  CHECK (status IN ('trial','active','past_due','suspended','closed')),
  base_currency   char(3) NOT NULL REFERENCES platform.currencies,
  default_locale  text NOT NULL DEFAULT 'ru',
  timezone        text NOT NULL DEFAULT 'Europe/Moscow',
  country_code    char(2),
  settings        jsonb NOT NULL DEFAULT '{}',
  data_region     text NOT NULL DEFAULT 'eu',    -- для будущего шардирования по регионам
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);

-- Глобальная учётная запись (один e-mail может состоять в нескольких организациях)
CREATE TABLE platform.users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           citext NOT NULL UNIQUE,
  email_verified_at timestamptz,
  password_hash   text,                          -- argon2id; NULL при входе только через SSO
  full_name       text NOT NULL,
  phone           text,
  locale          text NOT NULL DEFAULT 'ru',
  avatar_url      text,
  mfa_secret_enc  bytea,                         -- TOTP, зашифрован ключом приложения (KMS)
  mfa_enabled     boolean NOT NULL DEFAULT false,
  is_platform_admin boolean NOT NULL DEFAULT false,
  last_login_at   timestamptz,
  locked_until    timestamptz,
  failed_logins   int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.user_identities (          -- SSO: Google, Microsoft, SAML/OIDC
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform.users ON DELETE CASCADE,
  provider    text NOT NULL,
  subject     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);

CREATE TABLE platform.refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform.users ON DELETE CASCADE,
  tenant_id   uuid REFERENCES platform.tenants ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,             -- SHA-256, сам токен не хранится
  family_id   uuid NOT NULL,                     -- ротация + обнаружение повторного использования
  user_agent  text,
  ip          inet,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON platform.refresh_tokens (user_id);

-- =============================================================================
-- 2. BILLING SaaS — подписки организаций, счета платформы, баланс, потребление
--    (таблицы с tenant_id, но живут в platform: их пишет биллинг платформы,
--     арендатор видит их только на чтение через RLS)
-- =============================================================================

CREATE TABLE platform.subscriptions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  plan_id            uuid NOT NULL REFERENCES platform.plans,
  status             text NOT NULL CHECK (status IN ('trialing','active','past_due','canceled','expired')),
  billing_period     text NOT NULL CHECK (billing_period IN ('month','year')),
  seats              int NOT NULL DEFAULT 1 CHECK (seats > 0),
  current_period_start timestamptz NOT NULL,
  current_period_end   timestamptz NOT NULL,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  external_ref       text,                       -- id в Stripe/ЮKassa/…
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- не больше одной живой подписки на организацию
CREATE UNIQUE INDEX subscriptions_one_live ON platform.subscriptions (tenant_id)
  WHERE status IN ('trialing','active','past_due');

CREATE TABLE platform.tenant_modules (            -- модули, включённые организацией (в рамках тарифа)
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  module_code text NOT NULL REFERENCES platform.modules,
  enabled     boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, module_code)
);

CREATE TABLE platform.billing_invoices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  subscription_id uuid REFERENCES platform.subscriptions,
  number        text NOT NULL UNIQUE,
  status        text NOT NULL CHECK (status IN ('draft','open','paid','void','uncollectible')),
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  subtotal      numeric(19,4) NOT NULL,
  tax           numeric(19,4) NOT NULL DEFAULT 0,
  total         numeric(19,4) NOT NULL,
  lines         jsonb NOT NULL DEFAULT '[]',
  issued_at     timestamptz NOT NULL DEFAULT now(),
  due_at        timestamptz,
  paid_at       timestamptz
);
CREATE INDEX ON platform.billing_invoices (tenant_id);

-- Баланс организации (на скриншоте «0.00 USD»): журнал движений, баланс = сумма
CREATE TABLE platform.balance_transactions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('topup','charge','refund','bonus','adjustment')),
  amount        numeric(19,4) NOT NULL,          -- + пополнение, − списание
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  description   text,
  billing_invoice_id uuid REFERENCES platform.billing_invoices,
  external_ref  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON platform.balance_transactions (tenant_id, created_at);

CREATE TABLE platform.usage_counters (            -- для лимитов тарифа и платных SMS/e-mail
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  metric      text NOT NULL,                     -- 'api_calls','sms_sent','emails_sent','storage_bytes'
  period      date NOT NULL,                     -- день/месяц
  value       bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, metric, period)
);

-- =============================================================================
-- 3. ОРГАНИЗАЦИОННАЯ СТРУКТУРА, ПОЛЬЗОВАТЕЛИ, РОЛИ И ПРАВА
-- =============================================================================

-- Юрлица организации (у холдинга может быть несколько): реквизиты в счетах и договорах
CREATE TABLE app.legal_entities (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,                     -- полное юридическое наименование
  tax_id      text,
  registration_no text,
  vat_payer   boolean NOT NULL DEFAULT false,
  country_code char(2),
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  legal_address jsonb,
  bank_details jsonb,
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX legal_entities_one_default ON app.legal_entities (tenant_id) WHERE is_default AND deleted_at IS NULL;

CREATE TABLE app.branches (                     -- филиалы / офисы
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid,
  name        text NOT NULL,
  code        text,
  is_main     boolean NOT NULL DEFAULT false,
  currency    char(3) REFERENCES platform.currencies,
  timezone    text,
  address     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE SET NULL (legal_entity_id)
);
CREATE UNIQUE INDEX branches_one_main ON app.branches (tenant_id) WHERE is_main AND deleted_at IS NULL;

CREATE TABLE app.departments (                  -- отделы, дерево
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id   uuid,
  parent_id   uuid,
  name        text NOT NULL,
  head_member_id uuid,                           -- FK добавляется ниже (циклическая зависимость)
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.departments ON DELETE SET NULL (parent_id)
);

-- Членство пользователя в организации = «сотрудник»
CREATE TABLE app.members (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES platform.users ON DELETE RESTRICT,
  status        text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','disabled')),
  is_owner      boolean NOT NULL DEFAULT false,
  branch_id     uuid,
  department_id uuid,
  manager_id    uuid,                            -- непосредственный руководитель
  position      text,
  invited_by    uuid,
  joined_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments ON DELETE SET NULL (department_id),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES app.members ON DELETE SET NULL (manager_id)
);
CREATE INDEX ON app.members (user_id);           -- «в каких организациях я состою» (до установки tenant)

ALTER TABLE app.departments
  ADD FOREIGN KEY (tenant_id, head_member_id) REFERENCES app.members ON DELETE SET NULL (head_member_id);

CREATE TABLE app.roles (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text,
  is_system   boolean NOT NULL DEFAULT false,    -- 'Владелец','Администратор' — нельзя удалить
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- Право в роли + уровень охвата записей
CREATE TABLE app.role_permissions (
  tenant_id       uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES platform.permissions ON DELETE CASCADE,
  scope           text NOT NULL DEFAULT 'all'
                  CHECK (scope IN ('own','department','branch','all')),
  PRIMARY KEY (tenant_id, role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles ON DELETE CASCADE
);

CREATE TABLE app.member_roles (
  tenant_id   uuid NOT NULL,
  member_id   uuid NOT NULL,
  role_id     uuid NOT NULL,
  PRIMARY KEY (tenant_id, member_id, role_id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles ON DELETE CASCADE
);

-- Ограничение доступа к полям (напр. скрыть закупочную цену от менеджеров)
CREATE TABLE app.role_field_rules (
  tenant_id   uuid NOT NULL,
  role_id     uuid NOT NULL,
  entity_type text NOT NULL,
  field_name  text NOT NULL,
  access      text NOT NULL CHECK (access IN ('hidden','read','write')),
  PRIMARY KEY (tenant_id, role_id, entity_type, field_name),
  FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles ON DELETE CASCADE
);

CREATE TABLE app.api_keys (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  prefix      text NOT NULL,                     -- первые символы для отображения
  key_hash    bytea NOT NULL UNIQUE,             -- SHA-256 от ключа
  role_id     uuid NOT NULL,                     -- ключ действует с правами роли
  created_by  uuid,
  last_used_at timestamptz,
  expires_at  timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);

CREATE TABLE app.kpi_targets (                  -- план KPI сотрудника/отдела на период
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  member_id     uuid,
  department_id uuid,
  metric        text NOT NULL,                   -- 'revenue','deals_won','calls','tasks_done',...
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  target_value  numeric(19,4) NOT NULL,
  currency      char(3) REFERENCES platform.currencies,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nonnulls(member_id, department_id) = 1),
  CHECK (period_end >= period_start),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments ON DELETE CASCADE
);

-- Нумерация документов (счета, заказы) без пропусков, на организацию/филиал
CREATE TABLE app.number_sequences (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  doc_type    text NOT NULL,                     -- 'order','invoice','quote','return','shipment'
  scope_key   text NOT NULL DEFAULT '',          -- напр. id филиала или год
  prefix      text NOT NULL DEFAULT '',
  next_value  bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, doc_type, scope_key)
);

CREATE TABLE app.custom_field_definitions (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  entity_type text NOT NULL,                     -- 'company','contact','deal','product',...
  key         text NOT NULL,                     -- ключ в jsonb custom_fields
  label       jsonb NOT NULL,                    -- {"ru":"ИНН","en":"Tax ID"}
  data_type   text NOT NULL CHECK (data_type IN ('text','number','money','date','bool','select','multiselect','member','url')),
  options     jsonb,
  is_required boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entity_type, key)
);

CREATE TABLE app.tags (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  color       text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- Файлы (сами файлы — в S3-совместимом хранилище)
CREATE TABLE app.files (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  storage_key text NOT NULL,
  file_name   text NOT NULL,
  mime_type   text NOT NULL,
  size_bytes  bigint NOT NULL,
  sha256      bytea,
  uploaded_by uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES app.members ON DELETE SET NULL (uploaded_by)
);

-- =============================================================================
-- 4. CRM — компании, контакты, лиды, воронки, сделки, КП, взаимодействия, задачи
-- =============================================================================

-- Компания-контрагент: клиент, поставщик или оба. Здесь же B2B-условия.
CREATE TABLE app.companies (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  legal_name      text,
  tax_id          text,                          -- ИНН/VAT/EDRPOU
  registration_no text,
  is_customer     boolean NOT NULL DEFAULT true,
  is_supplier     boolean NOT NULL DEFAULT false,
  customer_type   text NOT NULL DEFAULT 'b2c' CHECK (customer_type IN ('b2c','b2b')),
  industry        text,
  website         text,
  email           citext,
  phone           text,
  billing_address jsonb,
  shipping_address jsonb,
  owner_id        uuid,                          -- ответственный менеджер
  branch_id       uuid,
  -- B2B-условия
  currency        char(3) REFERENCES platform.currencies,
  payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  credit_limit    numeric(19,4),                 -- NULL = без лимита
  default_discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (default_discount_pct BETWEEN 0 AND 100),
  price_list_id   uuid,                          -- FK ниже
  is_blocked      boolean NOT NULL DEFAULT false,-- стоп-отгрузка при просрочке
  custom_fields   jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id)
);
CREATE INDEX ON app.companies (tenant_id, owner_id);
CREATE INDEX ON app.companies (tenant_id, tax_id);
CREATE INDEX companies_name_trgm ON app.companies (tenant_id, lower(name));

CREATE TABLE app.contacts (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  first_name  text,
  last_name   text,
  email       citext,
  phone       text,
  position    text,
  owner_id    uuid,
  consent_marketing boolean NOT NULL DEFAULT false,  -- GDPR / 152-ФЗ
  consent_at  timestamptz,
  custom_fields jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (coalesce(first_name, last_name, email::text, phone) IS NOT NULL),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id)
);
CREATE INDEX ON app.contacts (tenant_id, email);
CREATE INDEX ON app.contacts (tenant_id, phone);

-- Контакт может работать в нескольких компаниях
CREATE TABLE app.company_contacts (
  tenant_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  contact_id  uuid NOT NULL,
  role        text,                              -- 'ЛПР','бухгалтер',...
  is_primary  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, company_id, contact_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE
);

CREATE TABLE app.lead_sources (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,                     -- 'Сайт','Реклама','Звонок','Партнёр'
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE app.leads (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  title         text NOT NULL,
  status        text NOT NULL DEFAULT 'new'
                CHECK (status IN ('new','in_progress','qualified','converted','disqualified')),
  source_id     uuid,
  contact_name  text,
  company_name  text,
  email         citext,
  phone         text,
  estimated_value numeric(19,4),
  currency      char(3) REFERENCES platform.currencies,
  owner_id      uuid,
  branch_id     uuid,
  utm           jsonb,                           -- utm_source/medium/campaign
  disqualify_reason text,
  -- результат конвертации
  converted_at  timestamptz,
  converted_company_id uuid,
  converted_contact_id uuid,
  converted_deal_id    uuid,                     -- FK ниже
  custom_fields jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES app.lead_sources ON DELETE SET NULL (source_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, converted_company_id) REFERENCES app.companies ON DELETE SET NULL (converted_company_id),
  FOREIGN KEY (tenant_id, converted_contact_id) REFERENCES app.contacts ON DELETE SET NULL (converted_contact_id)
);
CREATE INDEX ON app.leads (tenant_id, status, owner_id);

CREATE TABLE app.pipelines (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  is_default  boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE app.pipeline_stages (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  pipeline_id uuid NOT NULL,
  name        text NOT NULL,
  sort_order  int NOT NULL,
  probability_pct smallint NOT NULL DEFAULT 0 CHECK (probability_pct BETWEEN 0 AND 100),
  kind        text NOT NULL DEFAULT 'open' CHECK (kind IN ('open','won','lost')),
  rotting_days int,                              -- подсветка «застрявших» сделок
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, pipeline_id, id),           -- для FK сделки (стадия обязана быть из воронки сделки)
  FOREIGN KEY (tenant_id, pipeline_id) REFERENCES app.pipelines ON DELETE CASCADE
);

CREATE TABLE app.deals (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  title         text NOT NULL,
  pipeline_id   uuid NOT NULL,
  stage_id      uuid NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  amount        numeric(19,4) NOT NULL DEFAULT 0,
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  expected_close_date date,
  closed_at     timestamptz,
  lost_reason   text,
  company_id    uuid,
  contact_id    uuid,
  owner_id      uuid,
  branch_id     uuid,
  source_lead_id uuid,
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  custom_fields jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, pipeline_id, stage_id) REFERENCES app.pipeline_stages (tenant_id, pipeline_id, id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, source_lead_id) REFERENCES app.leads ON DELETE SET NULL (source_lead_id)
);
CREATE INDEX ON app.deals (tenant_id, pipeline_id, stage_id) WHERE deleted_at IS NULL;
CREATE INDEX ON app.deals (tenant_id, owner_id, status);
CREATE INDEX ON app.deals (tenant_id, company_id);

ALTER TABLE app.leads
  ADD FOREIGN KEY (tenant_id, converted_deal_id) REFERENCES app.deals ON DELETE SET NULL (converted_deal_id);

-- История переходов по стадиям — для аналитики конверсии и скорости воронки
CREATE TABLE app.deal_stage_history (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  deal_id     uuid NOT NULL,
  from_stage_id uuid,
  to_stage_id uuid NOT NULL,
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_stage_id) REFERENCES app.pipeline_stages ON DELETE SET NULL (from_stage_id),
  FOREIGN KEY (tenant_id, to_stage_id) REFERENCES app.pipeline_stages ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, changed_by) REFERENCES app.members ON DELETE SET NULL (changed_by)
);
CREATE INDEX ON app.deal_stage_history (tenant_id, deal_id, changed_at);

-- Связи «запись ↔ тег» (полиморфные; тип ограничен CHECK)
CREATE TABLE app.entity_tags (
  tenant_id   uuid NOT NULL,
  tag_id      uuid NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('company','contact','lead','deal','product','order')),
  entity_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, entity_type, entity_id, tag_id),
  FOREIGN KEY (tenant_id, tag_id) REFERENCES app.tags ON DELETE CASCADE
);

-- =============================================================================
-- 5. КАТАЛОГ, СКЛАДЫ, ПОСТАВЩИКИ
-- =============================================================================

CREATE TABLE app.units (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  code        text NOT NULL,                     -- 'pcs','kg','m','box'
  name        jsonb NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE app.product_categories (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  parent_id   uuid,
  name        jsonb NOT NULL,                    -- {"ru":"…","en":"…"}
  slug        text NOT NULL,
  sort_order  int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.product_categories ON DELETE SET NULL (parent_id)
);

-- Товар (карточка). Продаётся всегда вариант (SKU); у простого товара один вариант.
CREATE TABLE app.products (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL DEFAULT 'goods' CHECK (kind IN ('goods','service','bundle')),
  name        jsonb NOT NULL,
  description jsonb,
  category_id uuid,
  unit_id     uuid,
  brand       text,
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  custom_fields jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.product_categories ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES app.units ON DELETE SET NULL (unit_id)
);

CREATE TABLE app.product_variants (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL,
  sku         text NOT NULL,
  barcode     text,
  attributes  jsonb NOT NULL DEFAULT '{}',       -- {"color":"red","size":"XL"}
  base_price  numeric(19,4) NOT NULL DEFAULT 0 CHECK (base_price >= 0),  -- розничная цена
  cost_price  numeric(19,4),                     -- закупочная (скрывается правами полей)
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  weight_g    int,
  dimensions_mm int[],                           -- {Д,Ш,В}
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (tenant_id, product_id) REFERENCES app.products ON DELETE CASCADE
);
CREATE INDEX ON app.product_variants (tenant_id, barcode);

CREATE TABLE app.product_images (
  tenant_id   uuid NOT NULL,
  product_id  uuid NOT NULL,
  file_id     uuid NOT NULL,
  sort_order  int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, product_id, file_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES app.products ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id) REFERENCES app.files ON DELETE CASCADE
);

-- Поставщик товара (поставщик = company с is_supplier)
CREATE TABLE app.supplier_products (
  tenant_id   uuid NOT NULL,
  supplier_id uuid NOT NULL,
  variant_id  uuid NOT NULL,
  supplier_sku text,
  purchase_price numeric(19,4),
  currency    char(3) REFERENCES platform.currencies,
  lead_time_days int,
  min_order_qty numeric(19,4),
  PRIMARY KEY (tenant_id, supplier_id, variant_id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);

CREATE TABLE app.warehouses (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id   uuid,
  name        text NOT NULL,
  code        text,
  address     jsonb,
  is_active   boolean NOT NULL DEFAULT true,
  allow_negative_stock boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id)
);

-- Текущий остаток (кэш, пересчитываемый из stock_movements в одной транзакции)
CREATE TABLE app.stock_levels (
  tenant_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  on_hand       numeric(19,4) NOT NULL DEFAULT 0,
  reserved      numeric(19,4) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  reorder_point numeric(19,4),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, warehouse_id, variant_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);

-- Журнал движения товара — источник истины для складского учёта (не изменяется)
CREATE TABLE app.stock_movements (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty <> 0),   -- + приход, − расход
  reason        text NOT NULL CHECK (reason IN ('purchase','sale','return','transfer_in','transfer_out','adjustment','write_off','initial')),
  unit_cost     numeric(19,4),
  ref_type      text,                            -- 'order','return','purchase_order','inventory_count'
  ref_id        uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.stock_movements (tenant_id, variant_id, created_at);

CREATE TABLE app.purchase_orders (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        text NOT NULL,
  supplier_id   uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','partially_received','received','canceled')),
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  total         numeric(19,4) NOT NULL DEFAULT 0,
  expected_at   date,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);

CREATE TABLE app.purchase_order_items (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL,
  variant_id    uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  qty_received  numeric(19,4) NOT NULL DEFAULT 0,
  unit_price    numeric(19,4) NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES app.purchase_orders ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants
);

-- =============================================================================
-- 6. B2B — прайс-листы, скидки, договоры
-- =============================================================================

CREATE TABLE app.price_lists (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,                     -- 'Опт-1','Дилер','Розница EUR'
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  -- если позиции нет в списке: цена = base_price * (1 - base_discount_pct/100)
  base_discount_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (base_discount_pct BETWEEN -100 AND 100),
  valid_from  date,
  valid_to    date,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE app.companies
  ADD FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id);

-- Цена варианта в прайс-листе, в т.ч. оптовые ступени (min_qty)
CREATE TABLE app.price_list_items (
  tenant_id     uuid NOT NULL,
  price_list_id uuid NOT NULL,
  variant_id    uuid NOT NULL,
  min_qty       numeric(19,4) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  price         numeric(19,4) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (tenant_id, price_list_id, variant_id, min_qty),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);

-- Персональные / акционные скидки
CREATE TABLE app.discount_rules (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  company_id    uuid,                            -- NULL = для всех
  category_id   uuid,                            -- NULL = на всё
  variant_id    uuid,
  kind          text NOT NULL CHECK (kind IN ('percent','fixed')),
  value         numeric(19,4) NOT NULL CHECK (value >= 0),
  min_order_amount numeric(19,4),
  min_qty       numeric(19,4),
  promo_code    text,
  priority      int NOT NULL DEFAULT 0,
  is_stackable  boolean NOT NULL DEFAULT false,
  valid_from    timestamptz,
  valid_to      timestamptz,
  is_active     boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  CHECK (kind <> 'percent' OR value <= 100),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.product_categories ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);
CREATE UNIQUE INDEX discount_rules_promo ON app.discount_rules (tenant_id, lower(promo_code)) WHERE promo_code IS NOT NULL;

CREATE TABLE app.contracts (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL,
  number        text NOT NULL,
  title         text NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired','terminated')),
  signed_at     date,
  valid_from    date,
  valid_to      date,
  -- персональные условия, переопределяют условия компании на период договора
  payment_terms_days int,
  credit_limit  numeric(19,4),
  price_list_id uuid,
  terms         jsonb NOT NULL DEFAULT '{}',     -- прочие условия: доставка, бонусы, штрафы
  file_id       uuid,
  owner_id      uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES app.files ON DELETE SET NULL (file_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id)
);

-- =============================================================================
-- 7. КОММЕРЧЕСКИЕ ПРЕДЛОЖЕНИЯ, КАНАЛЫ ПРОДАЖ, ЗАКАЗЫ, ВОЗВРАТЫ
-- =============================================================================

CREATE TABLE app.quotes (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  number      text NOT NULL,
  deal_id     uuid,
  company_id  uuid,
  contact_id  uuid,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','rejected','expired')),
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  subtotal    numeric(19,4) NOT NULL DEFAULT 0,
  discount_total numeric(19,4) NOT NULL DEFAULT 0,
  tax_total   numeric(19,4) NOT NULL DEFAULT 0,
  total       numeric(19,4) NOT NULL DEFAULT 0,
  valid_until date,
  owner_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE SET NULL (deal_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id)
);

CREATE TABLE app.quote_items (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  quote_id    uuid NOT NULL,
  variant_id  uuid,                              -- NULL = произвольная строка
  description text NOT NULL,
  qty         numeric(19,4) NOT NULL CHECK (qty > 0),
  unit_price  numeric(19,4) NOT NULL,
  discount_pct numeric(5,2) NOT NULL DEFAULT 0,
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0,
  line_total  numeric(19,4) NOT NULL,
  sort_order  int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES app.quotes ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE SET NULL (variant_id)
);

-- Канал продаж: ручные продажи, B2B-портал, собственный магазин, Shopify/WooCommerce/маркетплейс
CREATE TABLE app.sales_channels (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('manual','b2b_portal','storefront','opencart','shopify','woocommerce','prestashop','prom','marketplace','custom_api')),
  integration_id uuid,                           -- FK ниже (учётные данные подключения)
  price_list_id uuid,
  warehouse_id uuid,                             -- откуда списывать / какие остатки публиковать
  sync_prices boolean NOT NULL DEFAULT false,
  sync_stock  boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz,
  is_active   boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE SET NULL (warehouse_id)
);

-- Соответствие наших вариантов товарам во внешнем магазине
CREATE TABLE app.channel_listings (
  tenant_id   uuid NOT NULL,
  channel_id  uuid NOT NULL,
  variant_id  uuid NOT NULL,
  external_id text NOT NULL,
  external_url text,
  last_pushed_price numeric(19,4),
  last_pushed_qty   numeric(19,4),
  last_synced_at timestamptz,
  sync_error  text,
  PRIMARY KEY (tenant_id, channel_id, variant_id),
  UNIQUE (tenant_id, channel_id, external_id),
  FOREIGN KEY (tenant_id, channel_id) REFERENCES app.sales_channels ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE
);

CREATE TABLE app.orders (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        text NOT NULL,
  channel_id    uuid,
  external_id   text,                            -- id заказа во внешнем магазине
  status        text NOT NULL DEFAULT 'new'
                CHECK (status IN ('draft','new','confirmed','processing','shipped','delivered','completed','canceled')),
  payment_status text NOT NULL DEFAULT 'unpaid'
                CHECK (payment_status IN ('unpaid','partially_paid','paid','refunded','partially_refunded')),
  company_id    uuid,
  contact_id    uuid,
  deal_id       uuid,
  quote_id      uuid,
  contract_id   uuid,
  branch_id     uuid,
  warehouse_id  uuid,
  owner_id      uuid,
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  exchange_rate numeric(20,10) NOT NULL DEFAULT 1,   -- к базовой валюте организации на дату заказа
  price_list_id uuid,
  subtotal      numeric(19,4) NOT NULL DEFAULT 0,
  discount_total numeric(19,4) NOT NULL DEFAULT 0,
  tax_total     numeric(19,4) NOT NULL DEFAULT 0,
  shipping_total numeric(19,4) NOT NULL DEFAULT 0,
  total         numeric(19,4) NOT NULL DEFAULT 0,
  shipping_address jsonb,
  billing_address  jsonb,
  customer_note text,
  ordered_at    timestamptz NOT NULL DEFAULT now(),
  custom_fields jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, channel_id) REFERENCES app.sales_channels ON DELETE SET NULL (channel_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE SET NULL (deal_id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES app.quotes ON DELETE SET NULL (quote_id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES app.contracts ON DELETE SET NULL (contract_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE SET NULL (warehouse_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES app.price_lists ON DELETE SET NULL (price_list_id)
);
CREATE UNIQUE INDEX orders_external ON app.orders (tenant_id, channel_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX ON app.orders (tenant_id, status, ordered_at);
CREATE INDEX ON app.orders (tenant_id, company_id);

CREATE TABLE app.order_items (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL,
  variant_id  uuid,
  sku         text,                              -- снимок на момент заказа
  name        text NOT NULL,
  qty         numeric(19,4) NOT NULL CHECK (qty > 0),
  unit_price  numeric(19,4) NOT NULL,
  discount_total numeric(19,4) NOT NULL DEFAULT 0,
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0,
  tax_total   numeric(19,4) NOT NULL DEFAULT 0,
  line_total  numeric(19,4) NOT NULL,
  unit_cost   numeric(19,4),                     -- себестоимость для маржи
  qty_shipped numeric(19,4) NOT NULL DEFAULT 0,
  qty_returned numeric(19,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE SET NULL (variant_id)
);
CREATE INDEX ON app.order_items (tenant_id, order_id);
CREATE INDEX ON app.order_items (tenant_id, variant_id);

CREATE TABLE app.order_status_history (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  changed_by  uuid,                              -- NULL = система/автоматизация
  comment     text,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, changed_by) REFERENCES app.members ON DELETE SET NULL (changed_by)
);

CREATE TABLE app.returns (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  number      text NOT NULL,
  order_id    uuid NOT NULL,
  status      text NOT NULL DEFAULT 'requested'
              CHECK (status IN ('requested','approved','rejected','in_transit','received','refunded','closed')),
  reason      text,
  warehouse_id uuid,                             -- куда принимается товар
  refund_amount numeric(19,4) NOT NULL DEFAULT 0,
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE SET NULL (warehouse_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);

CREATE TABLE app.return_items (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  return_id     uuid NOT NULL,
  order_item_id uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  condition     text CHECK (condition IN ('new','opened','damaged','defective')),
  restock       boolean NOT NULL DEFAULT true,
  refund_amount numeric(19,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES app.returns ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items
);

-- =============================================================================
-- 8. ФИНАНСЫ — счета клиентам, платежи, распределение оплат, доходы/расходы
-- =============================================================================

CREATE TABLE app.money_accounts (                -- кассы, расчётные счета, платёжные шлюзы
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('cash','bank','card_gateway','ewallet')),
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  legal_entity_id uuid,                          -- от чьего юрлица
  branch_id   uuid,
  bank_details jsonb,
  opening_balance numeric(19,4) NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE SET NULL (legal_entity_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id)
);

CREATE TABLE app.finance_categories (           -- статьи доходов/расходов, дерево
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  parent_id   uuid,
  name        text NOT NULL,
  direction   text NOT NULL CHECK (direction IN ('income','expense')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.finance_categories ON DELETE SET NULL (parent_id)
);

-- Счёт на оплату клиенту (или входящий счёт поставщика)
CREATE TABLE app.invoices (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  number      text NOT NULL,
  direction   text NOT NULL DEFAULT 'outgoing' CHECK (direction IN ('outgoing','incoming')),
  status      text NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft','issued','partially_paid','paid','overdue','void')),
  company_id  uuid,
  contact_id  uuid,
  order_id    uuid,
  contract_id uuid,
  purchase_order_id uuid,
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  exchange_rate numeric(20,10) NOT NULL DEFAULT 1,
  subtotal    numeric(19,4) NOT NULL DEFAULT 0,
  tax_total   numeric(19,4) NOT NULL DEFAULT 0,
  total       numeric(19,4) NOT NULL DEFAULT 0,
  amount_paid numeric(19,4) NOT NULL DEFAULT 0,  -- кэш суммы payment_allocations
  issue_date  date NOT NULL DEFAULT current_date,
  due_date    date,
  legal_entity_id uuid,                          -- от чьего юрлица
  branch_id   uuid,
  owner_id    uuid,
  file_id     uuid,                              -- сгенерированный PDF
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, direction, number),
  CHECK (amount_paid >= 0 AND amount_paid <= total),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE SET NULL (order_id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES app.contracts ON DELETE SET NULL (contract_id),
  FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES app.purchase_orders ON DELETE SET NULL (purchase_order_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE SET NULL (legal_entity_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES app.files ON DELETE SET NULL (file_id)
);
-- Дебиторка: открытые счета по компании и сроку
CREATE INDEX invoices_receivables ON app.invoices (tenant_id, company_id, due_date)
  WHERE direction = 'outgoing' AND status IN ('issued','partially_paid','overdue');

CREATE TABLE app.invoice_items (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL,
  order_item_id uuid,
  description text NOT NULL,
  qty         numeric(19,4) NOT NULL CHECK (qty > 0),
  unit_price  numeric(19,4) NOT NULL,
  tax_rate_pct numeric(5,2) NOT NULL DEFAULT 0,
  line_total  numeric(19,4) NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items ON DELETE SET NULL (order_item_id)
);

-- Платёж (поступление или выплата). Распределяется по счетам через payment_allocations.
CREATE TABLE app.payments (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  direction   text NOT NULL CHECK (direction IN ('in','out')),
  status      text NOT NULL DEFAULT 'completed' CHECK (status IN ('pending','completed','failed','refunded')),
  method      text NOT NULL CHECK (method IN ('cash','bank_transfer','card','online','offset','other')),
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  exchange_rate numeric(20,10) NOT NULL DEFAULT 1,
  money_account_id uuid NOT NULL,
  company_id  uuid,
  paid_at     timestamptz NOT NULL DEFAULT now(),
  external_ref text,                             -- id транзакции в банке/шлюзе (идемпотентность)
  comment     text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES app.money_accounts,
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE UNIQUE INDEX payments_external ON app.payments (tenant_id, money_account_id, external_ref) WHERE external_ref IS NOT NULL;

CREATE TABLE app.payment_allocations (
  tenant_id   uuid NOT NULL,
  payment_id  uuid NOT NULL,
  invoice_id  uuid NOT NULL,
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),  -- в валюте счёта
  PRIMARY KEY (tenant_id, payment_id, invoice_id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices
);

-- Операции «Доходы/расходы» (ДДС). Платежи по счетам тоже порождают операцию.
CREATE TABLE app.finance_transactions (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  direction   text NOT NULL CHECK (direction IN ('income','expense','transfer')),
  category_id uuid,
  money_account_id uuid NOT NULL,
  amount      numeric(19,4) NOT NULL CHECK (amount > 0),
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  amount_base numeric(19,4) NOT NULL,            -- в базовой валюте организации
  occurred_on date NOT NULL,
  payment_id  uuid,
  company_id  uuid,
  branch_id   uuid,
  description text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.finance_categories ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES app.money_accounts,
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.finance_transactions (tenant_id, occurred_on);

CREATE TABLE app.revenue_plans (                 -- планирование выручки
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  period_month date NOT NULL CHECK (extract(day FROM period_month) = 1),
  branch_id   uuid,
  category_id uuid,
  planned_amount numeric(19,4) NOT NULL,
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.finance_categories ON DELETE CASCADE
);

-- =============================================================================
-- 9. ЛОГИСТИКА — службы доставки, отправки, трекинг
-- =============================================================================

-- Интеграции с внешними сервисами (почтовые службы, магазины, платёжки, телефония, SMS)
CREATE TABLE app.integrations (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  provider    text NOT NULL,                     -- 'nova_poshta','cdek','dhl','shopify','stripe','twilio',...
  category    text NOT NULL CHECK (category IN ('carrier','store','payment','messaging','telephony','accounting','other')),
  name        text NOT NULL,
  credentials_enc bytea,                         -- зашифровано envelope-шифрованием (KMS), не jsonb!
  settings    jsonb NOT NULL DEFAULT '{}',
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','error','disabled')),
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE app.sales_channels
  ADD FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE SET NULL (integration_id);

CREATE TABLE app.shipments (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  number        text NOT NULL,
  direction     text NOT NULL DEFAULT 'outbound' CHECK (direction IN ('outbound','return')),
  order_id      uuid,
  return_id     uuid,
  carrier_integration_id uuid,                   -- NULL = своя доставка / самовывоз
  carrier_code  text,                            -- для своих служб без API
  service_level text,                            -- 'express','standard','to_pickup_point'
  tracking_number text,
  status        text NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft','label_created','handed_over','in_transit','at_pickup_point','delivered','failed','returned','canceled')),
  warehouse_id  uuid,
  ship_to       jsonb NOT NULL,
  weight_g      int,
  declared_value numeric(19,4),
  cod_amount    numeric(19,4),                   -- наложенный платёж
  shipping_cost numeric(19,4),
  currency      char(3) REFERENCES platform.currencies,
  label_file_id uuid,
  route_id      uuid,                            -- рейс собственной доставки (будущий модуль маршрутов)
  shipped_at    timestamptz,
  delivered_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (num_nonnulls(order_id, return_id) >= 1),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders,
  FOREIGN KEY (tenant_id, return_id) REFERENCES app.returns,
  FOREIGN KEY (tenant_id, carrier_integration_id) REFERENCES app.integrations ON DELETE SET NULL (carrier_integration_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE SET NULL (warehouse_id),
  FOREIGN KEY (tenant_id, label_file_id) REFERENCES app.files ON DELETE SET NULL (label_file_id)
);
CREATE INDEX ON app.shipments (tenant_id, tracking_number);
CREATE INDEX ON app.shipments (tenant_id, status) WHERE status NOT IN ('delivered','canceled','returned');

CREATE TABLE app.shipment_items (
  tenant_id     uuid NOT NULL,
  shipment_id   uuid NOT NULL,
  order_item_id uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, shipment_id, order_item_id),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES app.shipments ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items
);

CREATE TABLE app.shipment_events (               -- статусы трекинга от службы доставки
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL,
  status      text NOT NULL,
  carrier_status text,                           -- статус в терминах перевозчика
  location    text,
  occurred_at timestamptz NOT NULL,
  raw         jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES app.shipments ON DELETE CASCADE
);
CREATE INDEX ON app.shipment_events (tenant_id, shipment_id, occurred_at);

-- =============================================================================
-- 10. ВЗАИМОДЕЙСТВИЯ, ЗАДАЧИ, ЗАМЕТКИ (привязка к CRM-сущностям)
--     Используем явные nullable FK вместо полиморфной пары (type,id):
--     так сохраняется ссылочная целостность и изоляция арендатора.
-- =============================================================================

CREATE TABLE app.activities (                    -- история взаимодействий
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('call','email','sms','meeting','message','visit','system')),
  direction   text CHECK (direction IN ('in','out')),
  subject     text,
  body        text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  duration_sec int,
  member_id   uuid,
  company_id  uuid,
  contact_id  uuid,
  lead_id     uuid,
  deal_id     uuid,
  order_id    uuid,
  external_id text,                              -- id письма/звонка во внешней системе
  meta        jsonb NOT NULL DEFAULT '{}',       -- запись звонка, адреса письма и т.п.
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nonnulls(company_id, contact_id, lead_id, deal_id, order_id) >= 1),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE SET NULL (member_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lead_id) REFERENCES app.leads ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE
);
CREATE INDEX ON app.activities (tenant_id, company_id, occurred_at DESC);
CREATE INDEX ON app.activities (tenant_id, contact_id, occurred_at DESC);
CREATE INDEX ON app.activities (tenant_id, deal_id, occurred_at DESC);
CREATE INDEX ON app.activities (tenant_id, lead_id, occurred_at DESC);

CREATE TABLE app.tasks (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  description text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','canceled')),
  priority    smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
  due_at      timestamptz,
  remind_at   timestamptz,
  completed_at timestamptz,
  assignee_id uuid,
  created_by  uuid,                              -- NULL = создана автоматизацией
  automation_rule_id uuid,                       -- FK ниже
  company_id  uuid,
  contact_id  uuid,
  lead_id     uuid,
  deal_id     uuid,
  order_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES app.members ON DELETE SET NULL (assignee_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lead_id) REFERENCES app.leads ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE
);
CREATE INDEX ON app.tasks (tenant_id, assignee_id, status, due_at);
CREATE INDEX tasks_reminders ON app.tasks (remind_at) WHERE status IN ('open','in_progress') AND remind_at IS NOT NULL;

CREATE TABLE app.notes (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  body        text NOT NULL,
  is_pinned   boolean NOT NULL DEFAULT false,
  author_id   uuid,
  company_id  uuid,
  contact_id  uuid,
  lead_id     uuid,
  deal_id     uuid,
  order_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nonnulls(company_id, contact_id, lead_id, deal_id, order_id) = 1),
  FOREIGN KEY (tenant_id, author_id) REFERENCES app.members ON DELETE SET NULL (author_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lead_id) REFERENCES app.leads ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE CASCADE
);

-- =============================================================================
-- 11. АВТОМАТИЗАЦИЯ, УВЕДОМЛЕНИЯ, ВЕБХУКИ, OUTBOX
-- =============================================================================

CREATE TABLE app.automation_rules (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  trigger_event text NOT NULL,                   -- 'deal.stage_changed','order.created','invoice.overdue','schedule.cron'
  trigger_config jsonb NOT NULL DEFAULT '{}',    -- напр. {"pipeline_id":…,"to_stage_id":…} или {"cron":"0 9 * * 1"}
  conditions  jsonb NOT NULL DEFAULT '[]',       -- [{"field":"amount","op":">","value":100000}]
  actions     jsonb NOT NULL,                    -- [{"type":"create_task",…},{"type":"set_status",…},{"type":"send_webhook",…}]
  run_order   int NOT NULL DEFAULT 0,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (jsonb_typeof(actions) = 'array' AND jsonb_array_length(actions) > 0),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.automation_rules (tenant_id, trigger_event) WHERE is_active;

ALTER TABLE app.tasks
  ADD FOREIGN KEY (tenant_id, automation_rule_id) REFERENCES app.automation_rules ON DELETE SET NULL (automation_rule_id);

CREATE TABLE app.automation_runs (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  rule_id     uuid NOT NULL,
  event_id    uuid,                              -- outbox_events.id
  entity_type text,
  entity_id   uuid,
  status      text NOT NULL CHECK (status IN ('skipped','succeeded','failed')),
  depth       smallint NOT NULL DEFAULT 0,       -- защита от бесконечных цепочек правил
  error       text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES app.automation_rules ON DELETE CASCADE
);
CREATE INDEX ON app.automation_runs (tenant_id, rule_id, started_at DESC);

-- Доменные события: пишутся в той же транзакции, что и изменение (transactional outbox),
-- затем воркер раздаёт их автоматизациям, вебхукам, уведомлениям, синхронизации.
CREATE TABLE app.outbox_events (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  event_type  text NOT NULL,                     -- 'deal.updated'
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  payload     jsonb NOT NULL,
  actor_member_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX outbox_unprocessed ON app.outbox_events (occurred_at) WHERE processed_at IS NULL;

CREATE TABLE app.notifications (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  member_id   uuid NOT NULL,
  kind        text NOT NULL,                     -- 'task.due','deal.assigned','mention',...
  title       text NOT NULL,
  body        text,
  link        text,
  channels    text[] NOT NULL DEFAULT '{in_app}',-- in_app, email, push, telegram
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE CASCADE
);
CREATE INDEX ON app.notifications (tenant_id, member_id, created_at DESC) WHERE read_at IS NULL;

CREATE TABLE app.notification_preferences (
  tenant_id   uuid NOT NULL,
  member_id   uuid NOT NULL,
  kind        text NOT NULL,
  channels    text[] NOT NULL,
  PRIMARY KEY (tenant_id, member_id, kind),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE CASCADE
);

-- Исходящие SMS / e-mail клиентам (на скриншоте — счётчики «SMS», «E-mail»)
CREATE TABLE app.outbound_messages (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  channel     text NOT NULL CHECK (channel IN ('email','sms','messenger')),
  integration_id uuid,
  to_address  text NOT NULL,
  subject     text,
  body        text NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed','bounced')),
  contact_id  uuid,
  company_id  uuid,
  sent_by     uuid,
  external_id text,
  cost        numeric(19,4),
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE SET NULL (integration_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, sent_by) REFERENCES app.members ON DELETE SET NULL (sent_by)
);

CREATE TABLE app.webhook_endpoints (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  url         text NOT NULL CHECK (url ~ '^https://'),
  description text,
  events      text[] NOT NULL,                   -- {'deal.created','order.*'}
  secret_enc  bytea NOT NULL,                    -- секрет для HMAC-подписи, зашифрован
  is_active   boolean NOT NULL DEFAULT true,
  failure_count int NOT NULL DEFAULT 0,          -- автоотключение после N подряд
  disabled_reason text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);

CREATE TABLE app.webhook_deliveries (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  endpoint_id uuid NOT NULL,
  event_id    uuid NOT NULL,
  event_type  text NOT NULL,
  attempt     smallint NOT NULL DEFAULT 1,
  status      text NOT NULL CHECK (status IN ('pending','succeeded','failed','gave_up')),
  response_code smallint,
  response_body_excerpt text,
  duration_ms int,
  next_retry_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES app.webhook_endpoints ON DELETE CASCADE
);
CREATE INDEX webhook_retry ON app.webhook_deliveries (next_retry_at) WHERE status = 'pending';

-- =============================================================================
-- 12. ЖУРНАЛ ДЕЙСТВИЙ (аудит) — секционирован по месяцам, только INSERT
-- =============================================================================

CREATE TABLE app.audit_log (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type  text NOT NULL CHECK (actor_type IN ('member','api_key','system','platform_admin')),
  actor_id    uuid,
  action      text NOT NULL,                     -- 'create','update','delete','login','export','permission_change'
  entity_type text,
  entity_id   uuid,
  changes     jsonb,                             -- {"field":[old,new]}; секреты не пишутся
  ip          inet,
  user_agent  text,
  request_id  text,
  PRIMARY KEY (tenant_id, occurred_at, id)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX ON app.audit_log (tenant_id, entity_type, entity_id, occurred_at DESC);
CREATE INDEX ON app.audit_log (tenant_id, actor_id, occurred_at DESC);

-- Пример секций (в продакшене создаются заранее джобом / pg_partman)
CREATE TABLE app.audit_log_2026_12 PARTITION OF app.audit_log FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
CREATE TABLE app.audit_log_2027_01 PARTITION OF app.audit_log FOR VALUES FROM ('2027-01-01') TO ('2027-02-01');
CREATE TABLE app.audit_log_default PARTITION OF app.audit_log DEFAULT;

-- =============================================================================
-- 12a. ПЛАТНЫЕ УСЛУГИ: тарифы SMS и списание с баланса организации   (v0.2)
-- =============================================================================

-- Цена единицы платной услуги. plan_id NULL = цена по умолчанию для всех тарифов.
CREATE TABLE platform.usage_prices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  metric      text NOT NULL CHECK (metric IN ('sms','viber','email_bulk','storage_gb_month')),
  plan_id     uuid REFERENCES platform.plans ON DELETE CASCADE,
  country_code char(2),                          -- SMS в разные страны стоит по-разному; NULL = любая
  unit_price  numeric(19,6) NOT NULL CHECK (unit_price >= 0),
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  valid_from  timestamptz NOT NULL DEFAULT now(),
  valid_to    timestamptz
);
CREATE INDEX ON platform.usage_prices (metric, plan_id, valid_from);

-- Текущий баланс (кэш суммы balance_transactions; обновляется в той же транзакции).
-- CHECK не даёт уйти в минус дальше разрешённого овердрафта — SMS при нуле не отправится.
CREATE TABLE platform.tenant_balances (
  tenant_id   uuid PRIMARY KEY REFERENCES platform.tenants ON DELETE CASCADE,
  currency    char(3) NOT NULL REFERENCES platform.currencies,
  balance     numeric(19,4) NOT NULL DEFAULT 0,
  overdraft_limit numeric(19,4) NOT NULL DEFAULT 0 CHECK (overdraft_limit >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (balance >= -overdraft_limit)
);

ALTER TABLE platform.balance_transactions
  ADD COLUMN usage_metric text,
  ADD COLUMN usage_qty    numeric(19,4),
  ADD COLUMN usage_price_id uuid REFERENCES platform.usage_prices,
  ADD COLUMN idempotency_key text,
  ADD CONSTRAINT balance_tx_usage_chk
      CHECK (kind <> 'charge' OR usage_metric IS NULL OR (usage_qty > 0 AND amount < 0));
CREATE UNIQUE INDEX balance_tx_idem ON platform.balance_transactions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- SMS ссылается на списание, которым он оплачен (одно списание может покрывать пачку SMS)
ALTER TABLE app.outbound_messages
  ADD COLUMN segments smallint NOT NULL DEFAULT 1 CHECK (segments > 0),   -- длинная SMS = несколько частей
  ADD COLUMN balance_transaction_id uuid;   -- FK не ставим: таблица в platform без tenant-составного ключа

-- =============================================================================
-- 12b. УКРАИНА: реквизиты и налоги   (v0.2)
-- =============================================================================

ALTER TABLE app.legal_entities
  ADD COLUMN edrpou        text CHECK (edrpou ~ '^\d{8}$'),           -- ЄДРПОУ юрлица
  ADD COLUMN rnokpp        text CHECK (rnokpp ~ '^\d{10}$'),          -- РНОКПП ФОП
  ADD COLUMN vat_ipn       text CHECK (vat_ipn ~ '^\d{10,12}$'),      -- ІПН платника ПДВ
  ADD COLUMN tax_system    text NOT NULL DEFAULT 'general'
        CHECK (tax_system IN ('general','single_1','single_2','single_3','single_3_vat')),
  ADD COLUMN iban          text CHECK (iban ~ '^[A-Z]{2}\d{2}[A-Z0-9]{1,30}$'),
  ADD COLUMN director_name text,
  ADD COLUMN accountant_name text,
  ADD CONSTRAINT legal_entity_vat_chk CHECK (NOT vat_payer OR vat_ipn IS NOT NULL);

ALTER TABLE app.companies
  ADD COLUMN edrpou  text CHECK (edrpou ~ '^\d{8}$'),
  ADD COLUMN rnokpp  text CHECK (rnokpp ~ '^\d{10}$'),
  ADD COLUMN vat_ipn text CHECK (vat_ipn ~ '^\d{10,12}$'),
  ADD COLUMN iban    text;
CREATE INDEX ON app.companies (tenant_id, edrpou);

-- Ставки налогов организации (ПДВ 20 % / 14 % / 7 % / 0 % / звільнено, акциз)
CREATE TABLE app.tax_rates (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  code        text NOT NULL,                     -- 'VAT20','VAT7','VAT0','VAT_EXEMPT'
  name        jsonb NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('vat','excise','other')),
  rate_pct    numeric(5,2) NOT NULL CHECK (rate_pct BETWEEN 0 AND 100),
  is_exempt   boolean NOT NULL DEFAULT false,
  valid_from  date,
  valid_to    date,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
ALTER TABLE app.products ADD COLUMN tax_rate_id uuid,
  ADD FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES app.tax_rates ON DELETE SET NULL (tax_rate_id);
ALTER TABLE app.products ADD COLUMN uktzed_code text;   -- код УКТ ЗЕД (нужен в податковій накладній)

-- Податкова накладна / розрахунок коригування (реєстрація в ЄРПН через провайдера ЕДО)
CREATE TABLE app.tax_invoices (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  kind            text NOT NULL DEFAULT 'tax_invoice' CHECK (kind IN ('tax_invoice','adjustment')),
  number          text NOT NULL,
  issue_date      date NOT NULL,
  company_id      uuid,                          -- NULL = зведена на неплатника ПДВ / роздріб
  corrects_id     uuid,                          -- для розрахунку коригування: какую ПН корректирует
  first_event     text NOT NULL CHECK (first_event IN ('shipment','payment')),  -- правило першої події
  invoice_id      uuid,
  order_id        uuid,
  payment_id      uuid,
  base_amount     numeric(19,4) NOT NULL,
  vat_amount      numeric(19,4) NOT NULL,
  status          text NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft','signed','sent','registered','blocked','rejected','canceled')),
  registration_no text,                          -- номер у ЄРПН
  registered_at   timestamptz,
  deadline_at     date,                          -- граничний строк реєстрації
  xml_file_id     uuid,
  provider_ref    text,                          -- id у сервісі ЕДО (M.E.Doc, Вчасно, …)
  lines           jsonb NOT NULL DEFAULT '[]',   -- снимок строк: УКТ ЗЕД, кол-во, цена, ставка
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, kind, number, issue_date),
  CHECK (kind <> 'adjustment' OR corrects_id IS NOT NULL),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, corrects_id) REFERENCES app.tax_invoices,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.invoices ON DELETE SET NULL (invoice_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE SET NULL (order_id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments ON DELETE SET NULL (payment_id),
  FOREIGN KEY (tenant_id, xml_file_id) REFERENCES app.files ON DELETE SET NULL (xml_file_id)
);
CREATE INDEX tax_invoices_deadline ON app.tax_invoices (tenant_id, deadline_at)
  WHERE status IN ('draft','signed','sent');

-- Фискальные чеки ПРРО (Checkbox и т.п.) — при оплате от физлиц наличными/картой
CREATE TABLE app.fiscal_receipts (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  integration_id  uuid,                          -- подключение к ПРРО
  kind            text NOT NULL CHECK (kind IN ('sale','return','service_in','service_out')),
  order_id        uuid,
  payment_id      uuid,
  return_id       uuid,
  total           numeric(19,4) NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fiscalized','offline','failed')),
  fiscal_number   text,
  receipt_url     text,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  fiscalized_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE SET NULL (integration_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders ON DELETE SET NULL (order_id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments ON DELETE SET NULL (payment_id),
  FOREIGN KEY (tenant_id, return_id) REFERENCES app.returns ON DELETE SET NULL (return_id)
);

-- Перевозчики Украины и платёжки — значения provider в app.integrations
-- (без жёсткого CHECK, чтобы добавлять провайдеров без миграции):
--   'nova_poshta','ukrposhta','meest' · 'liqpay','monobank' · 'checkbox' (ПРРО) · 'medoc','vchasno' (ЕДО)
ALTER TABLE app.shipments
  ADD COLUMN recipient_warehouse_ref text,       -- відділення / поштомат перевозчика
  ADD COLUMN cod_payment_status text CHECK (cod_payment_status IN ('awaiting','received','transferred','returned'));

-- =============================================================================
-- 12c. ПАРТИИ И СЕРИЙНЫЕ НОМЕРА   (v0.2)
-- =============================================================================

ALTER TABLE app.product_variants
  ADD COLUMN tracking text NOT NULL DEFAULT 'none' CHECK (tracking IN ('none','lot','serial')),
  ADD COLUMN shelf_life_days int CHECK (shelf_life_days > 0);

-- Партия: приход от поставщика с датой производства / сроком годности и себестоимостью
CREATE TABLE app.inventory_lots (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  variant_id    uuid NOT NULL,
  lot_number    text NOT NULL,
  supplier_id   uuid,
  purchase_order_id uuid,
  manufactured_on date,
  expires_on    date,
  unit_cost     numeric(19,4),
  currency      char(3) REFERENCES platform.currencies,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, variant_id, lot_number),
  UNIQUE (tenant_id, variant_id, id),            -- для FK, которые требуют совпадения товара
  CHECK (expires_on IS NULL OR manufactured_on IS NULL OR expires_on >= manufactured_on),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES app.companies ON DELETE SET NULL (supplier_id),
  FOREIGN KEY (tenant_id, purchase_order_id) REFERENCES app.purchase_orders ON DELETE SET NULL (purchase_order_id)
);
CREATE INDEX lots_fefo ON app.inventory_lots (tenant_id, variant_id, expires_on);  -- FEFO: первым уходит то, что раньше истекает

-- Остаток по партиям (кэш; сумма по партиям = stock_levels.on_hand для товаров с tracking='lot')
CREATE TABLE app.stock_lot_levels (
  tenant_id     uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  lot_id        uuid NOT NULL,
  on_hand       numeric(19,4) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved      numeric(19,4) NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand),
  PRIMARY KEY (tenant_id, warehouse_id, lot_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id, lot_id) REFERENCES app.inventory_lots (tenant_id, variant_id, id) ON DELETE CASCADE
);

-- Серийный номер: одна физическая единица, её текущее место и статус
CREATE TABLE app.serial_numbers (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  variant_id    uuid NOT NULL,
  serial        text NOT NULL,
  lot_id        uuid,
  status        text NOT NULL DEFAULT 'in_stock'
                CHECK (status IN ('in_stock','reserved','sold','returned','written_off','in_repair')),
  warehouse_id  uuid,                            -- NULL, если не на складе
  order_item_id uuid,                            -- кому продан
  warranty_until date,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, variant_id, serial),
  CHECK ((status IN ('in_stock','reserved')) = (warehouse_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, variant_id, lot_id) REFERENCES app.inventory_lots (tenant_id, variant_id, id) ON DELETE SET NULL (lot_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses ON DELETE SET NULL (warehouse_id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items ON DELETE SET NULL (order_item_id)
);

-- Каждое движение может указывать партию или серийный номер; партия обязана быть того же товара
ALTER TABLE app.stock_movements
  ADD COLUMN lot_id uuid,
  ADD COLUMN serial_id uuid,
  ADD FOREIGN KEY (tenant_id, variant_id, lot_id) REFERENCES app.inventory_lots (tenant_id, variant_id, id),
  ADD FOREIGN KEY (tenant_id, serial_id) REFERENCES app.serial_numbers,
  ADD CONSTRAINT stock_mov_serial_qty CHECK (serial_id IS NULL OR abs(qty) = 1);

-- Какие партии ушли в строку заказа (нужно для отзыва партии и для себестоимости)
CREATE TABLE app.order_item_lots (
  tenant_id     uuid NOT NULL,
  order_item_id uuid NOT NULL,
  lot_id        uuid NOT NULL,
  qty           numeric(19,4) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id, order_item_id, lot_id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lot_id) REFERENCES app.inventory_lots
);

ALTER TABLE app.return_items
  ADD COLUMN lot_id uuid,
  ADD COLUMN serial_id uuid,
  ADD FOREIGN KEY (tenant_id, lot_id) REFERENCES app.inventory_lots,
  ADD FOREIGN KEY (tenant_id, serial_id) REFERENCES app.serial_numbers;

-- =============================================================================
-- 12d. БУХГАЛТЕРСКИЙ УЧЁТ (двойная запись, план счетов Украины)   (v0.2)
--   Учёт ведётся по юрлицу. Документы CRM/склада/финансов не пишут в проводки
--   напрямую: сервис проведения по правилам posting_rules создаёт journal_entries.
-- =============================================================================

-- Шаблон плана счетов (наказ Мінфіну № 291) — общий для платформы
CREATE TABLE platform.coa_templates (
  country_code char(2) NOT NULL,
  code        text NOT NULL,                     -- '311','361','631','641','701','901'
  name        jsonb NOT NULL,
  parent_code text,
  kind        text NOT NULL CHECK (kind IN ('active','passive','active_passive','off_balance')),
  PRIMARY KEY (country_code, code)
);

-- План счетов юрлица (копируется из шаблона, можно добавлять субсчета)
CREATE TABLE app.accounts (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  code            text NOT NULL,
  name            jsonb NOT NULL,
  parent_id       uuid,
  kind            text NOT NULL CHECK (kind IN ('active','passive','active_passive','off_balance')),
  is_postable     boolean NOT NULL DEFAULT true, -- синтетический счёт-группа = false
  is_currency     boolean NOT NULL DEFAULT false,-- валютный учёт
  -- какие аналитики (субконто) обязательны в проводке по счёту
  analytics       text[] NOT NULL DEFAULT '{}' CHECK (analytics <@ ARRAY['company','contract','variant','warehouse','lot','money_account','branch','member','finance_category']),
  is_active       boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, code),
  UNIQUE (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.accounts ON DELETE SET NULL (parent_id)
);

-- Периоды: закрытый месяц нельзя изменить
CREATE TABLE app.fiscal_periods (
  tenant_id       uuid NOT NULL,
  legal_entity_id uuid NOT NULL,
  period_month    date NOT NULL CHECK (extract(day FROM period_month) = 1),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by       uuid,
  closed_at       timestamptz,
  PRIMARY KEY (tenant_id, legal_entity_id, period_month),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, closed_by) REFERENCES app.members ON DELETE SET NULL (closed_by)
);

-- Правила проведения: тип документа -> шаблон проводок (Дт/Кт и откуда брать суммы)
CREATE TABLE app.posting_rules (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  doc_type        text NOT NULL,                 -- 'sale_shipment','customer_payment','purchase_receipt','return',...
  condition       jsonb NOT NULL DEFAULT '{}',   -- напр. {"vat_payer":true}
  lines           jsonb NOT NULL,                -- [{"debit":"361","credit":"701","amount":"total"},{"debit":"701","credit":"641","amount":"vat"}]
  is_active       boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE CASCADE
);

-- Бухгалтерская операция (документ-основание + набор проводок)
CREATE TABLE app.journal_entries (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  number          text NOT NULL,
  entry_date      date NOT NULL,
  description     text,
  source_type     text,                          -- 'order','shipment','invoice','payment','return','manual'
  source_id       uuid,
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted','reversed')),
  reversal_of_id  uuid,                          -- сторно: ссылка на исходную операцию
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, number),
  UNIQUE (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, reversal_of_id) REFERENCES app.journal_entries,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.journal_entries (tenant_id, source_type, source_id);
CREATE INDEX ON app.journal_entries (tenant_id, legal_entity_id, entry_date);

-- Проводка: одна строка = одна сторона (Дт или Кт). Сумма в гривне + валютная сумма.
CREATE TABLE app.journal_lines (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  entry_id        uuid NOT NULL,
  legal_entity_id uuid NOT NULL,                 -- дублируется, чтобы FK гарантировал: счёт из плана того же юрлица
  account_id      uuid NOT NULL,
  debit           numeric(19,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit          numeric(19,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  currency        char(3) REFERENCES platform.currencies,
  amount_currency numeric(19,4),
  -- аналитики (субконто)
  company_id      uuid,
  contract_id     uuid,
  variant_id      uuid,
  warehouse_id    uuid,
  lot_id          uuid,
  money_account_id uuid,
  branch_id       uuid,
  finance_category_id uuid,
  PRIMARY KEY (tenant_id, id),
  CHECK ((debit > 0) <> (credit > 0)),           -- ровно одна сторона
  FOREIGN KEY (tenant_id, legal_entity_id, entry_id) REFERENCES app.journal_entries (tenant_id, legal_entity_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, legal_entity_id, account_id) REFERENCES app.accounts (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies,
  FOREIGN KEY (tenant_id, contract_id) REFERENCES app.contracts,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES app.product_variants,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES app.warehouses,
  FOREIGN KEY (tenant_id, lot_id) REFERENCES app.inventory_lots,
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES app.money_accounts,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches,
  FOREIGN KEY (tenant_id, finance_category_id) REFERENCES app.finance_categories
);
CREATE INDEX ON app.journal_lines (tenant_id, account_id);
CREATE INDEX ON app.journal_lines (tenant_id, entry_id);
CREATE INDEX ON app.journal_lines (tenant_id, company_id) WHERE company_id IS NOT NULL;

-- Целостность учёта на уровне БД:
--  1) Дт = Кт по каждой операции (проверка в конце транзакции);
--  2) нельзя создавать/менять/удалять проводки в закрытом периоде;
--  3) проведённую операцию нельзя редактировать — только сторнировать.
CREATE OR REPLACE FUNCTION app.check_entry_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; eid uuid; tid uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_lines' THEN
    eid := COALESCE(NEW.entry_id, OLD.entry_id); tid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  ELSE
    eid := NEW.id; tid := NEW.tenant_id;
  END IF;
  SELECT COALESCE(sum(debit),0), COALESCE(sum(credit),0) INTO d, c
    FROM app.journal_lines WHERE tenant_id = tid AND entry_id = eid;
  IF d <> c THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debit % <> credit %', eid, d, c
      USING ERRCODE = 'check_violation';
  END IF;
  IF d = 0 AND EXISTS (SELECT 1 FROM app.journal_entries WHERE tenant_id = tid AND id = eid AND status = 'posted') THEN
    RAISE EXCEPTION 'posted journal entry % has no lines', eid USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER trg_lines_balanced AFTER INSERT OR UPDATE OR DELETE ON app.journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_entry_balanced();
CREATE CONSTRAINT TRIGGER trg_entry_balanced AFTER INSERT ON app.journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_entry_balanced();

CREATE OR REPLACE FUNCTION app.guard_journal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    e := COALESCE(NEW, OLD);
    IF TG_OP <> 'INSERT' AND OLD.status = 'posted'
       AND NOT (TG_OP = 'UPDATE' AND NEW.status = 'reversed'
                AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status')) THEN
      RAISE EXCEPTION 'posted journal entry % is immutable; create a reversal instead', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSE
    SELECT je.* INTO e FROM app.journal_entries je
     WHERE je.tenant_id = COALESCE(NEW.tenant_id, OLD.tenant_id) AND je.id = COALESCE(NEW.entry_id, OLD.entry_id);
    IF TG_OP <> 'INSERT' AND e.status = 'posted' THEN
      RAISE EXCEPTION 'lines of posted journal entry % are immutable', e.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM app.fiscal_periods p
              WHERE p.tenant_id = e.tenant_id AND p.legal_entity_id = e.legal_entity_id
                AND p.period_month = date_trunc('month', e.entry_date)::date AND p.status = 'closed') THEN
    RAISE EXCEPTION 'period % is closed for legal entity %', date_trunc('month', e.entry_date)::date, e.legal_entity_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

CREATE TRIGGER trg_guard_entries BEFORE INSERT OR UPDATE OR DELETE ON app.journal_entries
  FOR EACH ROW EXECUTE FUNCTION app.guard_journal();
CREATE TRIGGER trg_guard_lines BEFORE INSERT OR UPDATE OR DELETE ON app.journal_lines
  FOR EACH ROW EXECUTE FUNCTION app.guard_journal();

-- Оборотно-сальдовая ведомость за период (для отчётов и проверки)
CREATE OR REPLACE VIEW app.v_trial_balance WITH (security_invoker = true) AS
SELECT jl.tenant_id, jl.legal_entity_id, a.code AS account_code,
       date_trunc('month', je.entry_date)::date AS period_month,
       sum(jl.debit) AS debit_turnover, sum(jl.credit) AS credit_turnover
FROM app.journal_lines jl
JOIN app.journal_entries je ON je.tenant_id = jl.tenant_id AND je.id = jl.entry_id AND je.status IN ('posted','reversed')
JOIN app.accounts a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
GROUP BY 1,2,3,4;

-- =============================================================================
-- 12e. КАДРЫ И ЗАРПЛАТА   (v0.3)
--   Принцип «понятно без бухгалтера»: каждая строка расчётного листа хранит
--   человекочитаемое объяснение («ПДФО 18 % с 20 000,00 грн»), а ставки налогов
--   лежат в справочнике с датами действия — изменение закона = новая строка, не код.
-- =============================================================================

-- Ставки налогов на зарплату по стране и периоду (заполняет платформа)
CREATE TABLE platform.payroll_tax_rules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code  char(2) NOT NULL,
  code          text NOT NULL,                   -- 'PDFO','MIL_LEVY','ESV'
  payer         text NOT NULL CHECK (payer IN ('employee','employer')),  -- удерживается из зарплаты или сверху
  rate_pct      numeric(6,3) NOT NULL CHECK (rate_pct >= 0),
  base_cap_min_wages numeric(6,2),               -- макс. база в минимальных зарплатах (для ЄСВ), NULL = без лимита
  applies_to    text[] NOT NULL DEFAULT '{staff,part_time,civil_contract}',
  name          jsonb NOT NULL,                  -- {"uk":"Податок на доходи фізичних осіб","ru":"…"}
  explanation   jsonb NOT NULL,                  -- простое объяснение для интерфейса
  valid_from    date NOT NULL,
  valid_to      date,
  UNIQUE (country_code, code, valid_from)
);

CREATE TABLE platform.min_wages (
  country_code  char(2) NOT NULL,
  valid_from    date NOT NULL,
  monthly_amount numeric(19,2) NOT NULL,
  hourly_amount numeric(19,2),
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  PRIMARY KEY (country_code, valid_from)
);

-- Кадровая карточка. Сотрудник не обязан быть пользователем CRM (member_id может быть NULL).
CREATE TABLE app.employees (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,                 -- работодатель
  member_id       uuid,                          -- связь с учёткой CRM
  personnel_no    text NOT NULL,                 -- табельный номер
  last_name       text NOT NULL,
  first_name      text NOT NULL,
  middle_name     text,
  rnokpp          text CHECK (rnokpp ~ '^\d{10}$'),
  birth_date      date,
  phone           text,
  email           citext,
  employment_type text NOT NULL CHECK (employment_type IN ('staff','part_time','civil_contract')),
  is_main_job     boolean NOT NULL DEFAULT true,
  department_id   uuid,
  position        text NOT NULL,
  hire_date       date NOT NULL,
  termination_date date,
  termination_reason text,
  pay_type        text NOT NULL DEFAULT 'monthly' CHECK (pay_type IN ('monthly','hourly','piecework')),
  tax_benefit     boolean NOT NULL DEFAULT false,-- податкова соціальна пільга (подана заява)
  disability_group smallint CHECK (disability_group BETWEEN 1 AND 3),
  bank_iban       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, personnel_no),
  UNIQUE (tenant_id, legal_entity_id, id),
  CHECK (termination_date IS NULL OR termination_date >= hire_date),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE SET NULL (member_id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments ON DELETE SET NULL (department_id)
);

-- История окладов/ставок: «с какого числа сколько»
CREATE TABLE app.employee_pay_rates (
  tenant_id     uuid NOT NULL,
  employee_id   uuid NOT NULL,
  effective_from date NOT NULL,
  amount        numeric(19,2) NOT NULL CHECK (amount > 0),   -- оклад в месяц или ставка в час
  currency      char(3) NOT NULL DEFAULT 'UAH' REFERENCES platform.currencies,
  reason        text,                                         -- 'прийом','підвищення',...
  PRIMARY KEY (tenant_id, employee_id, effective_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees ON DELETE CASCADE
);

-- Отпуска, больничные, командировки
CREATE TABLE app.employee_absences (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('vacation','sick_leave','unpaid_leave','business_trip','maternity','other')),
  date_from     date NOT NULL,
  date_to       date NOT NULL,
  document_no   text,                            -- № лікарняного (ЕЛН)
  comment       text,
  PRIMARY KEY (tenant_id, id),
  CHECK (date_to >= date_from),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees ON DELETE CASCADE
);

-- Табель за месяц
CREATE TABLE app.timesheets (
  tenant_id     uuid NOT NULL,
  employee_id   uuid NOT NULL,
  period_month  date NOT NULL CHECK (extract(day FROM period_month) = 1),
  norm_days     numeric(5,2) NOT NULL,
  worked_days   numeric(5,2) NOT NULL DEFAULT 0,
  worked_hours  numeric(7,2) NOT NULL DEFAULT 0,
  details       jsonb NOT NULL DEFAULT '{}',     -- по дням, при необходимости
  PRIMARY KEY (tenant_id, employee_id, period_month),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees ON DELETE CASCADE
);

-- Расчёт зарплаты за период (аванс, основная, отпускные, при увольнении)
CREATE TABLE app.payroll_runs (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  period_month    date NOT NULL CHECK (extract(day FROM period_month) = 1),
  kind            text NOT NULL CHECK (kind IN ('advance','final','vacation','termination','bonus')),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','calculated','approved','paid','posted','canceled')),
  pay_date        date,
  total_gross     numeric(19,2) NOT NULL DEFAULT 0,
  total_net       numeric(19,2) NOT NULL DEFAULT 0,
  total_employer_taxes numeric(19,2) NOT NULL DEFAULT 0,
  journal_entry_id uuid,                         -- проводки Дт 23/91/92/93 Кт 661, 661/641, 661/642, …/651
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, legal_entity_id, journal_entry_id) REFERENCES app.journal_entries (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES app.members ON DELETE SET NULL (approved_by)
);
CREATE INDEX ON app.payroll_runs (tenant_id, legal_entity_id, period_month);

-- Расчётный лист сотрудника. Итоги согласованы на уровне БД: на руки = начислено − удержания.
CREATE TABLE app.payslips (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  payroll_run_id  uuid NOT NULL,
  employee_id     uuid NOT NULL,
  gross           numeric(19,2) NOT NULL CHECK (gross >= 0),           -- начислено
  deductions      numeric(19,2) NOT NULL DEFAULT 0 CHECK (deductions >= 0),  -- удержано (ПДФО, ВЗ, аванс, аліменти)
  net             numeric(19,2) NOT NULL,                                -- к выплате
  employer_taxes  numeric(19,2) NOT NULL DEFAULT 0 CHECK (employer_taxes >= 0), -- ЄСВ сверху
  summary         jsonb NOT NULL DEFAULT '{}',   -- краткое пояснение для сотрудника на его языке
  paid_payment_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, payroll_run_id, employee_id),
  CHECK (net = gross - deductions),
  FOREIGN KEY (tenant_id, payroll_run_id) REFERENCES app.payroll_runs ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES app.employees,
  FOREIGN KEY (tenant_id, paid_payment_id) REFERENCES app.payments ON DELETE SET NULL (paid_payment_id)
);

-- Строки расчётного листа: что начислено/удержано, с какой базы, по какой ставке и почему
CREATE TABLE app.payslip_lines (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  payslip_id    uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('earning','deduction','employer_tax')),
  code          text NOT NULL,                   -- 'SALARY','VACATION','SICK','BONUS','PDFO','MIL_LEVY','ESV','ADVANCE','ALIMONY'
  tax_rule_id   uuid REFERENCES platform.payroll_tax_rules,
  base          numeric(19,2),
  rate_pct      numeric(6,3),
  amount        numeric(19,2) NOT NULL CHECK (amount >= 0),
  explanation   text NOT NULL,                   -- «Військовий збір 5 % з 20 000,00 грн = 1 000,00 грн»
  sort_order    int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payslip_id) REFERENCES app.payslips ON DELETE CASCADE
);

-- Итоги расчётного листа должны совпадать с его строками (проверка в конце транзакции)
CREATE OR REPLACE FUNCTION app.check_payslip_totals() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE pid uuid; tid uuid; p record; e numeric; d numeric; t numeric;
BEGIN
  IF TG_TABLE_NAME = 'payslip_lines' THEN
    pid := COALESCE(NEW.payslip_id, OLD.payslip_id); tid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  ELSE
    pid := NEW.id; tid := NEW.tenant_id;
  END IF;
  SELECT * INTO p FROM app.payslips WHERE tenant_id = tid AND id = pid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(amount) FILTER (WHERE kind='earning'),0),
         COALESCE(sum(amount) FILTER (WHERE kind='deduction'),0),
         COALESCE(sum(amount) FILTER (WHERE kind='employer_tax'),0)
    INTO e, d, t FROM app.payslip_lines WHERE tenant_id = tid AND payslip_id = pid;
  IF (e, d, t) IS DISTINCT FROM (p.gross, p.deductions, p.employer_taxes) THEN
    RAISE EXCEPTION 'payslip % totals (%,%,%) do not match its lines (%,%,%)',
      pid, p.gross, p.deductions, p.employer_taxes, e, d, t USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_payslip_lines_totals AFTER INSERT OR UPDATE OR DELETE ON app.payslip_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payslip_totals();
CREATE CONSTRAINT TRIGGER trg_payslip_totals AFTER INSERT OR UPDATE ON app.payslips
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_payslip_totals();

-- =============================================================================
-- 12f. ОСНОВНЫЕ СРЕДСТВА И АМОРТИЗАЦИЯ   (v0.3)
-- =============================================================================

CREATE TABLE app.fixed_assets (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid NOT NULL,
  inventory_no    text NOT NULL,
  name            text NOT NULL,
  kind            text NOT NULL DEFAULT 'fixed' CHECK (kind IN ('fixed','intangible','low_value')),  -- ОЗ, НМА, МНМА
  tax_group       smallint CHECK (tax_group BETWEEN 1 AND 16),   -- група за ст. 138.3.3 ПКУ
  account_id      uuid,                          -- 10x / 11x / 12x
  depreciation_account_id uuid,                  -- 131 / 132
  expense_account_id uuid,                       -- 23 / 91 / 92 / 93
  status          text NOT NULL DEFAULT 'in_use' CHECK (status IN ('not_commissioned','in_use','conserved','disposed')),
  acquired_on     date,
  commissioned_on date,
  initial_cost    numeric(19,2) NOT NULL CHECK (initial_cost >= 0),
  salvage_value   numeric(19,2) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0),
  useful_life_months int NOT NULL CHECK (useful_life_months > 0),
  method          text NOT NULL DEFAULT 'straight_line'
                  CHECK (method IN ('straight_line','reducing_balance','accelerated_reducing','cumulative','production','one_time_50_50','one_time_100')),
  opening_accumulated numeric(19,2) NOT NULL DEFAULT 0,          -- для перенесённых из другой системы
  supplier_id     uuid,
  responsible_employee_id uuid,
  branch_id       uuid,
  serial_no       text,
  disposed_on     date,
  disposal_reason text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, legal_entity_id, inventory_no),
  CHECK (salvage_value <= initial_cost),
  CHECK (status <> 'disposed' OR disposed_on IS NOT NULL),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities,
  FOREIGN KEY (tenant_id, legal_entity_id, account_id) REFERENCES app.accounts (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id, depreciation_account_id) REFERENCES app.accounts (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id, expense_account_id) REFERENCES app.accounts (tenant_id, legal_entity_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES app.companies ON DELETE SET NULL (supplier_id),
  FOREIGN KEY (tenant_id, responsible_employee_id) REFERENCES app.employees ON DELETE SET NULL (responsible_employee_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id)
);

-- Начисленная амортизация: одна строка на объект за месяц
CREATE TABLE app.depreciation_entries (
  tenant_id       uuid NOT NULL,
  asset_id        uuid NOT NULL,
  period_month    date NOT NULL CHECK (extract(day FROM period_month) = 1),
  amount          numeric(19,2) NOT NULL CHECK (amount >= 0),
  accumulated     numeric(19,2) NOT NULL,        -- износ на конец месяца
  book_value      numeric(19,2) NOT NULL,        -- остаточная стоимость
  journal_entry_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, asset_id, period_month),
  CHECK (book_value >= 0),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES app.fixed_assets ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES app.journal_entries ON DELETE SET NULL (journal_entry_id)
);

-- События: модернизация, переоценка, перемещение, консервация, выбытие
CREATE TABLE app.fixed_asset_events (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  asset_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('commission','upgrade','repair','revaluation','transfer','conservation','reactivation','disposal')),
  event_date    date NOT NULL,
  amount        numeric(19,2),                   -- сумма модернизации / переоценки / выручки при продаже
  from_branch_id uuid,
  to_branch_id  uuid,
  to_employee_id uuid,
  comment       text,
  journal_entry_id uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES app.fixed_assets ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_branch_id) REFERENCES app.branches ON DELETE SET NULL (from_branch_id),
  FOREIGN KEY (tenant_id, to_branch_id) REFERENCES app.branches ON DELETE SET NULL (to_branch_id),
  FOREIGN KEY (tenant_id, to_employee_id) REFERENCES app.employees ON DELETE SET NULL (to_employee_id),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES app.journal_entries ON DELETE SET NULL (journal_entry_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);

-- =============================================================================
-- 12g. ОБМЕН С ВНЕШНИМИ СИСТЕМАМИ (BAS / 1С, M.E.Doc, Вчасно, магазины)   (v0.3)
-- =============================================================================

-- Соответствие наших записей объектам внешней системы (GUID в BAS/1С и т.п.)
CREATE TABLE app.external_links (
  tenant_id       uuid NOT NULL,
  integration_id  uuid NOT NULL,
  entity_type     text NOT NULL,                 -- 'company','product_variant','order','invoice','employee',...
  entity_id       uuid NOT NULL,
  external_id     text NOT NULL,
  external_version text,                         -- версия/дата изменения во внешней системе
  content_hash    bytea,                         -- чтобы не гонять неизменённые данные
  last_synced_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, integration_id, entity_type, entity_id),
  UNIQUE (tenant_id, integration_id, entity_type, external_id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE CASCADE
);

CREATE TABLE app.sync_jobs (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  integration_id  uuid NOT NULL,
  direction       text NOT NULL CHECK (direction IN ('import','export','both')),
  scope           text[] NOT NULL,               -- {'company','product_variant','invoice'}
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','partial','failed')),
  stats           jsonb NOT NULL DEFAULT '{}',   -- {"created":10,"updated":3,"skipped":120,"errors":1}
  errors          jsonb NOT NULL DEFAULT '[]',
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES app.integrations ON DELETE CASCADE
);
CREATE INDEX ON app.sync_jobs (tenant_id, integration_id, created_at DESC);

-- =============================================================================
-- 13. ТРИГГЕРЫ updated_at
-- =============================================================================
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_schema, c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.column_name = 'updated_at' AND c.table_schema IN ('app','platform')
      AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('CREATE TRIGGER trg_touch BEFORE UPDATE ON %I.%I
                    FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()', r.table_schema, r.table_name);
  END LOOP;
END $$;

-- =============================================================================
-- 14. ИЗОЛЯЦИЯ АРЕНДАТОРОВ — роли БД и Row Level Security
--
--   crm_owner  — владелец схемы, выполняет миграции (не используется приложением).
--   crm_app    — под ней работает API. NOBYPASSRLS. В начале каждой транзакции:
--                  SET LOCAL app.tenant_id = '<uuid из проверенного JWT>';
--                Без этой настройки app.current_tenant_id() = NULL и не видно ни строки.
--   crm_platform — сервисы платформы (биллинг, онбординг, воркеры по всем арендаторам),
--                  BYPASSRLS, отдельный пул соединений, отдельные секреты.
-- =============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    CREATE ROLE crm_app NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_platform') THEN
    CREATE ROLE crm_platform NOLOGIN BYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA app, platform TO crm_app, crm_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO crm_app, crm_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA platform TO crm_platform;
-- журнал аудита: приложение может только дописывать
REVOKE UPDATE, DELETE ON app.audit_log FROM crm_app;
-- приложение читает глобальные справочники, но не меняет их
GRANT SELECT ON platform.currencies, platform.exchange_rates, platform.permissions,
                platform.modules, platform.plans, platform.plan_modules,
                platform.usage_prices, platform.coa_templates,
                platform.payroll_tax_rules, platform.min_wages TO crm_app;
-- учётные записи: вход и профиль (поиск по e-mail до выбора организации)
GRANT SELECT, INSERT, UPDATE ON platform.users, platform.user_identities, platform.refresh_tokens TO crm_app;
-- данные биллинга организации — только чтение, только своей (RLS ниже)
GRANT SELECT ON platform.tenants, platform.subscriptions, platform.tenant_modules,
                platform.billing_invoices, platform.balance_transactions, platform.usage_counters,
                platform.tenant_balances TO crm_app;

-- RLS на все таблицы с колонкой tenant_id
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relnamespace::regnamespace::text AS sch, c.relname AS tbl
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE c.relnamespace IN ('app'::regnamespace, 'platform'::regnamespace)
      AND c.relkind IN ('r','p')             -- обычные и секционированные (секции наследуют через родителя)
      AND NOT c.relispartition
      AND c.relname <> 'refresh_tokens'      -- токены привязаны к пользователю, а не к организации
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', r.sch, r.tbl);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', r.sch, r.tbl);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I.%I
                     USING (tenant_id = app.current_tenant_id())
                     WITH CHECK (tenant_id = app.current_tenant_id())$p$, r.sch, r.tbl);
  END LOOP;
END $$;

-- Сама организация видна только себе
ALTER TABLE platform.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON platform.tenants USING (id = app.current_tenant_id());

-- members: до выбора организации пользователь должен увидеть свои членства
-- (app.user_id выставляется после проверки токена, до выбора tenant)
CREATE POLICY member_self_lookup ON app.members FOR SELECT
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
