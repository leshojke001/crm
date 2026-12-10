-- =============================================================================
-- 0005 — Import of clients from CSV / Excel (stage 1.4).
-- The file is read in the browser; the API receives mapped rows in batches, so an
-- import job keeps the totals, the first errors and lets the import be undone.
-- =============================================================================

CREATE TABLE app.import_jobs (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  entity      text NOT NULL CHECK (entity IN ('company','contact')),
  file_name   text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','undone')),
  duplicates  text NOT NULL CHECK (duplicates IN ('skip','update','create')),
  options     jsonb NOT NULL DEFAULT '{}',     -- tagIds, ownerId, createCompanies, column mapping
  total_rows  int NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  created     int NOT NULL DEFAULT 0,
  updated     int NOT NULL DEFAULT 0,
  skipped     int NOT NULL DEFAULT 0,
  failed      int NOT NULL DEFAULT 0,
  errors      jsonb NOT NULL DEFAULT '[]',     -- first 500 failed rows: [{n, errors: {field: code}}]
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  undone_at   timestamptz,
  undone_by   uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, undone_by) REFERENCES app.members ON DELETE SET NULL (undone_by)
);
CREATE INDEX ON app.import_jobs (tenant_id, created_at DESC);

-- Records created by an import (used to undo it).
ALTER TABLE app.companies ADD COLUMN import_id uuid;
ALTER TABLE app.companies ADD FOREIGN KEY (tenant_id, import_id) REFERENCES app.import_jobs ON DELETE SET NULL (import_id);
CREATE INDEX ON app.companies (tenant_id, import_id) WHERE import_id IS NOT NULL;
ALTER TABLE app.contacts ADD COLUMN import_id uuid;
ALTER TABLE app.contacts ADD FOREIGN KEY (tenant_id, import_id) REFERENCES app.import_jobs ON DELETE SET NULL (import_id);
CREATE INDEX ON app.contacts (tenant_id, import_id) WHERE import_id IS NOT NULL;

-- Lookups for duplicate detection by e-mail and phone digits.
-- e-mail is citext; phones are compared by their last 9 digits (0671234567 = +380 67 123 45 67).
CREATE INDEX companies_email ON app.companies (tenant_id, email) WHERE deleted_at IS NULL AND email IS NOT NULL;
CREATE INDEX contacts_email ON app.contacts (tenant_id, email) WHERE deleted_at IS NULL AND email IS NOT NULL;
CREATE INDEX companies_phone9 ON app.companies (tenant_id, right(regexp_replace(phone, '[^0-9]', '', 'g'), 9)) WHERE deleted_at IS NULL AND phone IS NOT NULL;
CREATE INDEX contacts_phone9 ON app.contacts (tenant_id, right(regexp_replace(phone, '[^0-9]', '', 'g'), 9)) WHERE deleted_at IS NULL AND phone IS NOT NULL;
CREATE INDEX companies_name_lower ON app.companies (tenant_id, lower(name)) WHERE deleted_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON app.import_jobs TO crm_app;
SELECT app.enable_tenant_rls('app.import_jobs'::regclass);

INSERT INTO platform.permissions (code, module, description) VALUES
  ('crm.client.import', 'crm', 'Import clients from CSV / Excel and undo imports');
