-- =============================================================================
-- 0003 — CRM clients (stage 1.2): companies (counterparties), contacts, the
-- links between them, tags, custom fields, notes and interaction history.
-- Removal of companies and contacts is soft (deleted_at) so that documents
-- and history keep their references.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;  -- substring search by name / e-mail / phone

CREATE TABLE app.tags (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  color       text NOT NULL DEFAULT 'slate',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX tags_name ON app.tags (tenant_id, lower(name));

-- Organization-defined fields; values live in custom_fields jsonb of the record.
CREATE TABLE app.custom_field_definitions (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  entity_type text NOT NULL CHECK (entity_type IN ('company','contact')),
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  data_type   text NOT NULL CHECK (data_type IN ('text','number','date','bool','select','url')),
  options     jsonb,                                 -- list of choices for 'select'
  is_required boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entity_type, key)
);

-- Counterparty: a customer, a supplier or both.
CREATE TABLE app.companies (
  tenant_id          uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  name               text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  legal_name         text,
  tax_id             text,                           -- ЄДРПОУ / РНОКПП / foreign VAT id
  is_customer        boolean NOT NULL DEFAULT true,
  is_supplier        boolean NOT NULL DEFAULT false,
  industry           text,
  website            text,
  email              citext,
  phone              text,
  address            text,
  description        text,
  currency           char(3) REFERENCES platform.currencies,
  payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  owner_id           uuid,                           -- responsible employee; drives data scopes
  branch_id          uuid,
  created_by         uuid,
  custom_fields      jsonb NOT NULL DEFAULT '{}',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.companies (tenant_id, owner_id) WHERE deleted_at IS NULL;
CREATE INDEX ON app.companies (tenant_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX companies_tax_id ON app.companies (tenant_id, tax_id) WHERE tax_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX companies_search ON app.companies USING gin ((lower(name || ' ' || coalesce(legal_name, '') || ' ' || coalesce(email::text, '') || ' ' || coalesce(phone, '') || ' ' || coalesce(tax_id, ''))) gin_trgm_ops);

CREATE TABLE app.contacts (
  tenant_id         uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  first_name        text,
  last_name         text,
  middle_name       text,                            -- по батькові
  email             citext,
  phone             text,
  position          text,
  birthday          date,
  description       text,
  consent_marketing boolean NOT NULL DEFAULT false,  -- consent to marketing messages (personal data law)
  consent_at        timestamptz,
  owner_id          uuid,
  created_by        uuid,
  custom_fields     jsonb NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT contacts_identified CHECK (coalesce(first_name, last_name, email::text, phone) IS NOT NULL),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.contacts (tenant_id, owner_id) WHERE deleted_at IS NULL;
CREATE INDEX ON app.contacts (tenant_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX ON app.contacts (tenant_id, email) WHERE deleted_at IS NULL;
CREATE INDEX contacts_search ON app.contacts USING gin ((lower(coalesce(last_name, '') || ' ' || coalesce(first_name, '') || ' ' || coalesce(middle_name, '') || ' ' || coalesce(email::text, '') || ' ' || coalesce(phone, ''))) gin_trgm_ops);

-- A contact can work for several companies.
CREATE TABLE app.company_contacts (
  tenant_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  contact_id  uuid NOT NULL,
  role        text,                                  -- директор, бухгалтер, ...
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, company_id, contact_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE
);
CREATE INDEX ON app.company_contacts (tenant_id, contact_id);
CREATE UNIQUE INDEX company_contacts_one_primary ON app.company_contacts (tenant_id, company_id) WHERE is_primary;

-- Tag links per record type (real foreign keys instead of a polymorphic pair).
CREATE TABLE app.company_tags (
  tenant_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  tag_id      uuid NOT NULL,
  PRIMARY KEY (tenant_id, company_id, tag_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, tag_id) REFERENCES app.tags ON DELETE CASCADE
);
CREATE INDEX ON app.company_tags (tenant_id, tag_id);
CREATE TABLE app.contact_tags (
  tenant_id   uuid NOT NULL,
  contact_id  uuid NOT NULL,
  tag_id      uuid NOT NULL,
  PRIMARY KEY (tenant_id, contact_id, tag_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, tag_id) REFERENCES app.tags ON DELETE CASCADE
);
CREATE INDEX ON app.contact_tags (tenant_id, tag_id);

-- Notes and interaction history. Each row belongs to one record; deals, orders
-- etc. get their own nullable columns in later migrations (and the CHECKs are widened).
CREATE TABLE app.notes (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  is_pinned   boolean NOT NULL DEFAULT false,
  author_id   uuid,
  company_id  uuid,
  contact_id  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT notes_one_record CHECK (num_nonnulls(company_id, contact_id) = 1),
  FOREIGN KEY (tenant_id, author_id) REFERENCES app.members ON DELETE SET NULL (author_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE
);
CREATE INDEX ON app.notes (tenant_id, company_id, created_at DESC);
CREATE INDEX ON app.notes (tenant_id, contact_id, created_at DESC);

CREATE TABLE app.activities (
  tenant_id    uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('call','email','sms','meeting','message','visit','system')),
  direction    text CHECK (direction IN ('in','out')),
  subject      text,
  body         text,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  duration_min int CHECK (duration_min BETWEEN 0 AND 1440),
  member_id    uuid,
  company_id   uuid,
  contact_id   uuid,
  meta         jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT activities_one_record CHECK (num_nonnulls(company_id, contact_id) = 1),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE SET NULL (member_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE
);
CREATE INDEX ON app.activities (tenant_id, company_id, occurred_at DESC);
CREATE INDEX ON app.activities (tenant_id, contact_id, occurred_at DESC);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.custom_field_definitions FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.companies FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.contacts  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.notes     FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE ON app.companies, app.contacts TO crm_app;          -- removal is soft
GRANT SELECT, INSERT, UPDATE, DELETE ON app.tags, app.custom_field_definitions, app.company_contacts,
  app.company_tags, app.contact_tags, app.notes, app.activities TO crm_app;
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY[
  'app.tags', 'app.custom_field_definitions', 'app.companies', 'app.contacts', 'app.company_contacts',
  'app.company_tags', 'app.contact_tags', 'app.notes', 'app.activities']::regclass[]) AS t;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('crm.client.read',     'crm', 'View companies and contacts (scoped)'),
  ('crm.client.create',   'crm', 'Create companies and contacts'),
  ('crm.client.update',   'crm', 'Edit companies and contacts, add notes and activities (scoped)'),
  ('crm.client.delete',   'crm', 'Delete companies and contacts (scoped)'),
  ('crm.settings.manage', 'crm', 'Manage tags and custom fields');

-- Existing organizations: employees work with all clients (scopes can be narrowed per role).
-- The migration owner is subject to FORCE RLS, so lift it for this one statement.
ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope)
SELECT r.tenant_id, r.id, p.code, p.scope
FROM app.roles r
CROSS JOIN (VALUES ('crm.client.read', 'all'), ('crm.client.create', 'all'), ('crm.client.update', 'all')) AS p(code, scope)
WHERE r.system_key = 'employee'
ON CONFLICT DO NOTHING;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
