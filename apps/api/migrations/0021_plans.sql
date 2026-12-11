-- 0021 — Plans and subscriptions (stage 5.1).
-- Plans are created by the platform owner in the platform admin panel: no prices are hard-coded.
-- An organization without a subscription has every feature (nothing that works today is taken away
-- until the platform owner assigns a plan).

-- Platform admin context: set by the API (set_config(..., is_local = true)) only after it has checked
-- platform.users.is_platform_admin (or PLATFORM_ADMIN_EMAILS) for the signed-in user.
CREATE OR REPLACE FUNCTION app.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.platform_admin', true), '') = 'on'
$$;
GRANT EXECUTE ON FUNCTION app.is_platform_admin() TO crm_app;

CREATE TABLE platform.plans (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9_-]*$' AND length(code) BETWEEN 2 AND 40),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description  text NOT NULL DEFAULT '',
  currency     char(3) NOT NULL REFERENCES platform.currencies,
  price_month  numeric(19,4) NOT NULL CHECK (price_month >= 0),
  price_year   numeric(19,4) CHECK (price_year >= 0),
  features     text[] NOT NULL DEFAULT '{}',
  max_members  int CHECK (max_members > 0),
  trial_days   int NOT NULL DEFAULT 0 CHECK (trial_days BETWEEN 0 AND 90),
  is_public    boolean NOT NULL DEFAULT true,
  is_active    boolean NOT NULL DEFAULT true,
  is_default   boolean NOT NULL DEFAULT false,
  sort         int NOT NULL DEFAULT 100,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT is_default OR is_active)
);
CREATE UNIQUE INDEX plans_one_default ON platform.plans ((true)) WHERE is_default;
CREATE TRIGGER trg_touch BEFORE UPDATE ON platform.plans FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The current subscription of an organization (one row per organization).
CREATE TABLE platform.subscriptions (
  tenant_id   uuid PRIMARY KEY REFERENCES platform.tenants ON DELETE CASCADE,
  plan_id     uuid NOT NULL REFERENCES platform.plans,
  status      text NOT NULL CHECK (status IN ('trial','active','past_due','canceled')),
  period      text NOT NULL DEFAULT 'month' CHECK (period IN ('month','year')),
  paid_until  date,                                   -- last paid / trial day, inclusive; NULL = open-ended
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON platform.subscriptions (plan_id);
CREATE TRIGGER trg_touch BEFORE UPDATE ON platform.subscriptions FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- What platform admins changed (plans, subscriptions, organization status).
CREATE TABLE platform.admin_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    uuid NOT NULL REFERENCES platform.users,
  tenant_id  uuid REFERENCES platform.tenants ON DELETE SET NULL,
  action     text NOT NULL,
  details    jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX ON platform.admin_log (tenant_id, at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.plans TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.subscriptions TO crm_app;
GRANT SELECT, INSERT ON platform.admin_log TO crm_app;
GRANT USAGE ON SEQUENCE platform.admin_log_id_seq TO crm_app;

-- Plans: everyone reads (price list), only platform admins change.
ALTER TABLE platform.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.plans FORCE ROW LEVEL SECURITY;
CREATE POLICY plans_read ON platform.plans FOR SELECT USING (true);
CREATE POLICY plans_admin_insert ON platform.plans FOR INSERT WITH CHECK (app.is_platform_admin());
CREATE POLICY plans_admin_update ON platform.plans FOR UPDATE USING (app.is_platform_admin());
CREATE POLICY plans_admin_delete ON platform.plans FOR DELETE USING (app.is_platform_admin());

-- Subscriptions: an organization reads its own; new organizations create their own (default plan);
-- platform admins read and change all.
ALTER TABLE platform.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_own_read ON platform.subscriptions FOR SELECT USING (tenant_id = app.current_tenant_id());
CREATE POLICY subscription_own_insert ON platform.subscriptions FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY subscription_admin ON platform.subscriptions USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

ALTER TABLE platform.admin_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.admin_log FORCE ROW LEVEL SECURITY;
CREATE POLICY admin_log_admin ON platform.admin_log USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());

-- Platform admins see every organization and its employees (read), and may change an organization's status.
CREATE POLICY tenant_platform_admin_read ON platform.tenants FOR SELECT USING (app.is_platform_admin());
CREATE POLICY tenant_platform_admin_update ON platform.tenants FOR UPDATE USING (app.is_platform_admin()) WITH CHECK (app.is_platform_admin());
CREATE POLICY member_platform_admin_read ON app.members FOR SELECT USING (app.is_platform_admin());
