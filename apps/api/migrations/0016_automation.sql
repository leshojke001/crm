-- =============================================================================
-- 0016 — Automation rules (stage 3.5): "when <event> happens [and conditions hold], create a task".
-- Rules run in the transaction of the change that triggered them, inside a savepoint: a failing rule is recorded on
-- the rule (last_error) and never rolls back the user's change.
-- =============================================================================

CREATE TABLE app.automation_rules (
  tenant_id      uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  event          text NOT NULL CHECK (length(event) <= 60),
  conditions     jsonb NOT NULL DEFAULT '{}',   -- {stageId?, minAmount?, shipmentStatus?, direction?}
  action         text NOT NULL DEFAULT 'create_task' CHECK (action IN ('create_task')),
  params         jsonb NOT NULL,                -- {title, description?, assignee: owner|actor|member, memberId?, dueInHours?, priority}
  is_active      boolean NOT NULL DEFAULT true,
  runs           int NOT NULL DEFAULT 0,
  last_run_at    timestamptz,
  last_error     text CHECK (length(last_error) <= 500),
  last_error_at  timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE INDEX ON app.automation_rules (tenant_id, event) WHERE is_active;
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.automation_rules FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.automation_rules TO crm_app;
SELECT app.enable_tenant_rls('app.automation_rules');

-- Tasks created by a rule keep a link to it (shown on the task, counted on the rule).
ALTER TABLE app.tasks ADD COLUMN automation_rule_id uuid;
ALTER TABLE app.tasks ADD FOREIGN KEY (tenant_id, automation_rule_id) REFERENCES app.automation_rules ON DELETE SET NULL (automation_rule_id);

INSERT INTO platform.permissions (code, module, description) VALUES
  ('automation.rule.manage', 'tasks', 'Manage automation rules (event → task)');
