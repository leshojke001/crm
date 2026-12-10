-- =============================================================================
-- 0004 — Sales pipelines and deals, tasks with reminders (stage 1.3).
-- =============================================================================

CREATE TABLE app.pipelines (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  currency    char(3) REFERENCES platform.currencies,   -- default currency of new deals; NULL = organization base
  is_default  boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX pipelines_one_default ON app.pipelines (tenant_id) WHERE is_default AND deleted_at IS NULL;
CREATE UNIQUE INDEX pipelines_name ON app.pipelines (tenant_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE app.pipeline_stages (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  pipeline_id uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind        text NOT NULL DEFAULT 'open' CHECK (kind IN ('open','won','lost')),
  probability smallint CHECK (probability BETWEEN 0 AND 100),
  color       text NOT NULL DEFAULT 'slate',
  sort_order  int NOT NULL DEFAULT 0,
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, pipeline_id) REFERENCES app.pipelines ON DELETE CASCADE
);
CREATE INDEX ON app.pipeline_stages (tenant_id, pipeline_id, sort_order);

CREATE TABLE app.deals (
  tenant_id           uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  title               text NOT NULL CHECK (length(title) BETWEEN 2 AND 200),
  pipeline_id         uuid NOT NULL,
  stage_id            uuid NOT NULL,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),  -- follows the stage kind
  company_id          uuid,
  contact_id          uuid,
  amount              numeric(19,4) CHECK (amount >= 0),
  currency            char(3) NOT NULL REFERENCES platform.currencies,
  expected_close_date date,
  closed_at           timestamptz,
  lost_reason         text,
  source              text,
  description         text,
  owner_id            uuid,
  created_by          uuid,
  stage_changed_at    timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, pipeline_id) REFERENCES app.pipelines,
  FOREIGN KEY (tenant_id, stage_id) REFERENCES app.pipeline_stages,
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app.members ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.deals (tenant_id, pipeline_id, stage_id) WHERE deleted_at IS NULL;
CREATE INDEX ON app.deals (tenant_id, owner_id) WHERE deleted_at IS NULL;
CREATE INDEX ON app.deals (tenant_id, company_id) WHERE deleted_at IS NULL;
CREATE INDEX ON app.deals (tenant_id, contact_id) WHERE deleted_at IS NULL;
CREATE INDEX deals_search ON app.deals USING gin (lower(title) gin_trgm_ops);

CREATE TABLE app.deal_stage_history (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  deal_id       uuid NOT NULL,
  from_stage_id uuid,
  to_stage_id   uuid NOT NULL,
  changed_by    uuid,
  changed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, from_stage_id) REFERENCES app.pipeline_stages ON DELETE SET NULL (from_stage_id),
  FOREIGN KEY (tenant_id, to_stage_id) REFERENCES app.pipeline_stages,
  FOREIGN KEY (tenant_id, changed_by) REFERENCES app.members ON DELETE SET NULL (changed_by)
);
CREATE INDEX ON app.deal_stage_history (tenant_id, deal_id, changed_at);

CREATE TABLE app.deal_tags (
  tenant_id uuid NOT NULL,
  deal_id   uuid NOT NULL,
  tag_id    uuid NOT NULL,
  PRIMARY KEY (tenant_id, deal_id, tag_id),
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, tag_id) REFERENCES app.tags ON DELETE CASCADE
);
CREATE INDEX ON app.deal_tags (tenant_id, tag_id);

CREATE TABLE app.tasks (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description   text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','canceled')),
  priority      smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  due_at        timestamptz,
  remind_at     timestamptz,
  reminder_dismissed_at timestamptz,
  completed_at  timestamptz,
  assignee_id   uuid,
  created_by    uuid,
  company_id    uuid,
  contact_id    uuid,
  deal_id       uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES app.members ON DELETE SET NULL (assignee_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE
);
CREATE INDEX ON app.tasks (tenant_id, assignee_id, status, due_at);
CREATE INDEX ON app.tasks (tenant_id, deal_id);
CREATE INDEX ON app.tasks (tenant_id, company_id);
CREATE INDEX ON app.tasks (tenant_id, contact_id);
CREATE INDEX tasks_reminders ON app.tasks (tenant_id, assignee_id, remind_at)
  WHERE status = 'open' AND remind_at IS NOT NULL AND reminder_dismissed_at IS NULL;

-- Notes and activities can now belong to a deal.
ALTER TABLE app.notes ADD COLUMN deal_id uuid,
  ADD FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  DROP CONSTRAINT notes_one_record,
  ADD CONSTRAINT notes_one_record CHECK (num_nonnulls(company_id, contact_id, deal_id) = 1);
CREATE INDEX ON app.notes (tenant_id, deal_id, created_at DESC);
ALTER TABLE app.activities ADD COLUMN deal_id uuid,
  ADD FOREIGN KEY (tenant_id, deal_id) REFERENCES app.deals ON DELETE CASCADE,
  DROP CONSTRAINT activities_one_record,
  ADD CONSTRAINT activities_one_record CHECK (num_nonnulls(company_id, contact_id, deal_id) = 1);
CREATE INDEX ON app.activities (tenant_id, deal_id, occurred_at DESC);

CREATE TRIGGER trg_touch BEFORE UPDATE ON app.pipelines FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.deals     FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.tasks     FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

GRANT SELECT, INSERT, UPDATE ON app.pipelines, app.pipeline_stages, app.deals TO crm_app;  -- removal is soft
GRANT SELECT, INSERT ON app.deal_stage_history TO crm_app;                                  -- append-only
GRANT SELECT, INSERT, UPDATE, DELETE ON app.deal_tags, app.tasks TO crm_app;
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY[
  'app.pipelines', 'app.pipeline_stages', 'app.deals', 'app.deal_stage_history', 'app.deal_tags', 'app.tasks']::regclass[]) AS t;

-- Default sales pipeline of an organization, in its language. Called when an organization is created.
CREATE OR REPLACE FUNCTION app.seed_default_pipeline(p_tenant uuid, p_locale text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  pid uuid := gen_random_uuid();
  names text[] := CASE WHEN p_locale = 'uk'
    THEN ARRAY['Новий', 'Кваліфікація', 'Пропозиція', 'Переговори', 'Успішно', 'Програно']
    ELSE ARRAY['New', 'Qualification', 'Proposal', 'Negotiation', 'Won', 'Lost'] END;
  kinds text[] := ARRAY['open', 'open', 'open', 'open', 'won', 'lost'];
  probs int[] := ARRAY[10, 25, 50, 75, 100, 0];
  colors text[] := ARRAY['slate', 'blue', 'indigo', 'amber', 'green', 'red'];
BEGIN
  INSERT INTO app.pipelines (tenant_id, id, name, is_default)
  VALUES (p_tenant, pid, CASE WHEN p_locale = 'uk' THEN 'Продажі' ELSE 'Sales' END, true);
  FOR i IN 1..6 LOOP
    INSERT INTO app.pipeline_stages (tenant_id, pipeline_id, name, kind, probability, color, sort_order)
    VALUES (p_tenant, pid, names[i], kinds[i], probs[i], colors[i], i);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION app.seed_default_pipeline(uuid, text) TO crm_app;

INSERT INTO platform.permissions (code, module, description) VALUES
  ('crm.deal.read',       'sales', 'View deals (scoped)'),
  ('crm.deal.create',     'sales', 'Create deals'),
  ('crm.deal.update',     'sales', 'Edit and move deals, add notes (scoped)'),
  ('crm.deal.delete',     'sales', 'Delete deals (scoped)'),
  ('crm.pipeline.manage', 'sales', 'Manage pipelines and stages'),
  ('task.task.read',      'tasks', 'View tasks (scoped by assignee; own tasks are always visible)'),
  ('task.task.create',    'tasks', 'Create tasks'),
  ('task.task.update',    'tasks', 'Edit and complete tasks (scoped)'),
  ('task.task.delete',    'tasks', 'Delete tasks (scoped)');

-- Existing organizations: default pipeline and employee permissions.
-- The migration owner is subject to FORCE RLS, so lift it for these statements.
ALTER TABLE platform.tenants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.pipelines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.pipeline_stages NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
SELECT app.seed_default_pipeline(t.id, t.default_locale) FROM platform.tenants t;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope)
SELECT r.tenant_id, r.id, p.code, 'all'
FROM app.roles r
CROSS JOIN (VALUES ('crm.deal.read'), ('crm.deal.create'), ('crm.deal.update'),
                   ('task.task.read'), ('task.task.create'), ('task.task.update')) AS p(code)
WHERE r.system_key = 'employee'
ON CONFLICT DO NOTHING;
ALTER TABLE platform.tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE app.pipelines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.pipeline_stages FORCE ROW LEVEL SECURITY;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
