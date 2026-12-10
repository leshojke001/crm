-- =============================================================================
-- 0002 — Company structure (stage 1.1): legal entities, branches, departments,
-- and assignment of members to a branch / department.
-- =============================================================================

-- Legal entities of the organization (a holding can have several). Ukrainian
-- requisites are validated by the API (ЄДРПОУ / РНОКПП checksums, IBAN).
CREATE TABLE app.legal_entities (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  kind          text NOT NULL DEFAULT 'company' CHECK (kind IN ('company','fop')),  -- юрособа / ФОП
  name          text NOT NULL CHECK (length(name) BETWEEN 2 AND 300),               -- full legal name
  short_name    text,
  tax_id        text,                                   -- ЄДРПОУ (8) for company, РНОКПП (10) for ФОП
  vat_payer     boolean NOT NULL DEFAULT false,
  vat_number    text,                                   -- ІПН платника ПДВ (12)
  country_code  char(2) NOT NULL DEFAULT 'UA',
  currency      char(3) NOT NULL REFERENCES platform.currencies,
  legal_address text,
  iban          text,
  bank_name     text,
  director_name text,
  is_default    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (NOT vat_payer OR vat_number IS NOT NULL)
);
CREATE UNIQUE INDEX legal_entities_one_default ON app.legal_entities (tenant_id) WHERE is_default AND deleted_at IS NULL;
CREATE UNIQUE INDEX legal_entities_tax_id ON app.legal_entities (tenant_id, country_code, tax_id) WHERE tax_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE app.branches (
  tenant_id       uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id uuid,
  name            text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  code            text,
  is_main         boolean NOT NULL DEFAULT false,
  timezone        text,
  address         text,
  phone           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES app.legal_entities ON DELETE SET NULL (legal_entity_id)
);
CREATE UNIQUE INDEX branches_one_main ON app.branches (tenant_id) WHERE is_main AND deleted_at IS NULL;
CREATE UNIQUE INDEX branches_name ON app.branches (tenant_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE app.departments (                         -- tree
  tenant_id      uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id      uuid,
  parent_id      uuid,
  name           text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  head_member_id uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.departments ON DELETE SET NULL (parent_id),
  FOREIGN KEY (tenant_id, head_member_id) REFERENCES app.members ON DELETE SET NULL (head_member_id)
);
CREATE INDEX ON app.departments (tenant_id, parent_id);

ALTER TABLE app.members
  ADD COLUMN branch_id uuid,
  ADD COLUMN department_id uuid,
  ADD FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches ON DELETE SET NULL (branch_id),
  ADD FOREIGN KEY (tenant_id, department_id) REFERENCES app.departments ON DELETE SET NULL (department_id);
CREATE INDEX ON app.members (tenant_id, branch_id);
CREATE INDEX ON app.members (tenant_id, department_id);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.legal_entities FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.branches       FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.departments    FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE ON app.legal_entities, app.branches, app.departments TO crm_app;  -- removal is soft (deleted_at)
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY['app.legal_entities', 'app.branches', 'app.departments']::regclass[]) AS t;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('org.structure.manage', 'org', 'Manage legal entities, branches and departments');
