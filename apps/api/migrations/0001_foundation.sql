-- =============================================================================
-- 0001 — Foundation (stage 0): accounts, organizations (tenants), members,
-- roles & permissions, invitations, one-time user tokens, audit log.
-- Based on the agreed target schema v0.2 (db/reference/schema.sql);
-- later stages add the remaining tables in their own migrations.
--
-- Tenant isolation, two independent layers:
--   1) every tenant table has PRIMARY KEY (tenant_id, id) and composite FKs;
--   2) FORCE ROW LEVEL SECURITY by current_setting('app.tenant_id'), which the
--      API sets with set_config(..., true) at the start of every transaction.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE SCHEMA IF NOT EXISTS platform;  -- global SaaS data (no tenant_id or platform-owned)
CREATE SCHEMA IF NOT EXISTS app;       -- tenant data (tenant_id + RLS)

-- Application role: the API logs in as a LOGIN role that is a member of crm_app.
-- NOBYPASSRLS is essential: RLS is enforced for it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    CREATE ROLE crm_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- Every migration that adds a tenant table calls this; a test verifies that
-- no table with a tenant_id column is left without forced RLS.
CREATE OR REPLACE FUNCTION app.enable_tenant_rls(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format($p$CREATE POLICY tenant_isolation ON %s
                   USING (tenant_id = app.current_tenant_id())
                   WITH CHECK (tenant_id = app.current_tenant_id())$p$, tbl);
END $$;

-- =============================================================================
-- PLATFORM
-- =============================================================================
CREATE TABLE platform.currencies (
  code        char(3) PRIMARY KEY,
  name        text NOT NULL,
  minor_units smallint NOT NULL DEFAULT 2
);
INSERT INTO platform.currencies (code, name) VALUES
  ('UAH', 'Ukrainian hryvnia'), ('USD', 'US dollar'), ('EUR', 'Euro');

CREATE TABLE platform.permissions (
  code        text PRIMARY KEY,
  module      text NOT NULL,
  description text
);
INSERT INTO platform.permissions (code, module, description) VALUES
  ('org.settings.read',   'org',   'View organization settings'),
  ('org.settings.update', 'org',   'Change organization settings'),
  ('team.member.read',    'team',  'View employees'),
  ('team.member.invite',  'team',  'Invite employees'),
  ('team.member.update',  'team',  'Change roles, position and status of employees'),
  ('team.role.read',      'team',  'View roles'),
  ('team.role.manage',    'team',  'Create, change and delete roles'),
  ('audit.log.read',      'audit', 'View the activity log');

-- Organization = tenant
CREATE TABLE platform.tenants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            citext NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$' AND length(slug) BETWEEN 3 AND 40),
  name            text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  status          text NOT NULL DEFAULT 'trial'
                  CHECK (status IN ('trial','active','past_due','suspended','closed')),
  base_currency   char(3) NOT NULL REFERENCES platform.currencies,
  default_locale  text NOT NULL DEFAULT 'uk',
  timezone        text NOT NULL DEFAULT 'Europe/Kyiv',
  country_code    char(2) DEFAULT 'UA',
  settings        jsonb NOT NULL DEFAULT '{}',
  data_region     text NOT NULL DEFAULT 'eu',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);

-- Global account: one e-mail can belong to several organizations
CREATE TABLE platform.users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             citext NOT NULL UNIQUE,
  email_verified_at timestamptz,
  password_hash     text,                        -- argon2id; NULL for SSO-only accounts
  full_name         text NOT NULL,
  phone             text,
  locale            text NOT NULL DEFAULT 'uk',
  avatar_url        text,
  mfa_secret_enc    bytea,
  mfa_enabled       boolean NOT NULL DEFAULT false,
  is_platform_admin boolean NOT NULL DEFAULT false,
  last_login_at     timestamptz,
  locked_until      timestamptz,
  failed_logins     int NOT NULL DEFAULT 0,
  password_changed_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform.refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform.users ON DELETE CASCADE,
  tenant_id   uuid REFERENCES platform.tenants ON DELETE SET NULL,  -- organization selected in this session
  token_hash  bytea NOT NULL UNIQUE,             -- SHA-256; the token itself is never stored
  family_id   uuid NOT NULL,                     -- rotation chain; reuse of a rotated token revokes the family
  user_agent  text,
  ip          inet,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  replaced_by uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON platform.refresh_tokens (user_id);
CREATE INDEX ON platform.refresh_tokens (family_id);

-- One-time tokens sent by e-mail (verification, password reset)
CREATE TABLE platform.user_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES platform.users ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON platform.user_tokens (user_id, purpose);

-- =============================================================================
-- APP — members, roles, permissions, invitations
-- =============================================================================
CREATE TABLE app.members (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES platform.users ON DELETE RESTRICT,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','disabled')),
  is_owner      boolean NOT NULL DEFAULT false,
  manager_id    uuid,
  position      text,
  invited_by    uuid,
  joined_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES app.members ON DELETE SET NULL (manager_id),
  FOREIGN KEY (tenant_id, invited_by) REFERENCES app.members ON DELETE SET NULL (invited_by)
);
CREATE INDEX ON app.members (user_id);
-- exactly one owner per organization
CREATE UNIQUE INDEX members_one_owner ON app.members (tenant_id) WHERE is_owner;

CREATE TABLE app.roles (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  description text,
  system_key  text CHECK (system_key IN ('admin','employee')),  -- system roles cannot be deleted or renamed
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, system_key)
);

CREATE TABLE app.role_permissions (
  tenant_id       uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES platform.permissions ON DELETE CASCADE,
  scope           text NOT NULL DEFAULT 'all' CHECK (scope IN ('own','department','branch','all')),
  PRIMARY KEY (tenant_id, role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles ON DELETE CASCADE
);

CREATE TABLE app.member_roles (
  tenant_id   uuid NOT NULL,
  member_id   uuid NOT NULL,
  role_id     uuid NOT NULL,
  PRIMARY KEY (tenant_id, member_id, role_id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES app.roles ON DELETE RESTRICT
);
CREATE INDEX ON app.member_roles (tenant_id, role_id);

-- Invitation of an e-mail (registered or not) into the organization
CREATE TABLE app.invitations (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  email       citext NOT NULL,
  role_ids    uuid[] NOT NULL,
  position    text,
  token_hash  bytea NOT NULL UNIQUE,
  invited_by  uuid,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_member_id uuid,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, invited_by) REFERENCES app.members ON DELETE SET NULL (invited_by),
  FOREIGN KEY (tenant_id, accepted_member_id) REFERENCES app.members ON DELETE SET NULL (accepted_member_id)
);
-- one pending invitation per e-mail per organization
CREATE UNIQUE INDEX invitations_one_pending ON app.invitations (tenant_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- =============================================================================
-- AUDIT LOG — append-only for the application role
-- =============================================================================
CREATE TABLE app.audit_log (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type  text NOT NULL CHECK (actor_type IN ('member','api_key','system','platform_admin')),
  actor_id    uuid,
  action      text NOT NULL,
  entity_type text,
  entity_id   uuid,
  changes     jsonb,
  ip          inet,
  user_agent  text,
  request_id  text,
  PRIMARY KEY (tenant_id, occurred_at, id)
) PARTITION BY RANGE (occurred_at);
CREATE INDEX ON app.audit_log (tenant_id, occurred_at DESC);
CREATE INDEX ON app.audit_log (tenant_id, entity_type, entity_id, occurred_at DESC);

-- Monthly partitions; the default partition catches anything not yet partitioned.
CREATE OR REPLACE FUNCTION app.ensure_audit_partition(month date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  m date := date_trunc('month', month)::date;
  name text := format('audit_log_%s', to_char(m, 'YYYY_MM'));
BEGIN
  IF to_regclass('app.' || name) IS NULL THEN
    EXECUTE format('CREATE TABLE app.%I PARTITION OF app.audit_log FOR VALUES FROM (%L) TO (%L)',
                   name, m, (m + interval '1 month')::date);
  END IF;
END $$;
CREATE TABLE app.audit_log_default PARTITION OF app.audit_log DEFAULT;
SELECT app.ensure_audit_partition((date_trunc('month', now()) + make_interval(months => i))::date)
  FROM generate_series(0, 2) AS i;

-- =============================================================================
-- updated_at triggers
-- =============================================================================
CREATE TRIGGER trg_touch BEFORE UPDATE ON platform.tenants FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON platform.users   FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.members      FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.roles        FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- =============================================================================
-- Grants
-- =============================================================================
GRANT USAGE ON SCHEMA app, platform TO crm_app;
GRANT SELECT ON platform.currencies, platform.permissions TO crm_app;
GRANT SELECT, INSERT, UPDATE ON platform.users, platform.refresh_tokens, platform.user_tokens TO crm_app;
GRANT SELECT, INSERT, UPDATE ON platform.tenants TO crm_app;           -- limited by RLS below
GRANT SELECT, INSERT, UPDATE, DELETE ON app.members, app.roles, app.role_permissions,
                                        app.member_roles, app.invitations TO crm_app;
GRANT SELECT, INSERT ON app.audit_log TO crm_app;                      -- append-only
GRANT EXECUTE ON FUNCTION app.current_tenant_id(), app.current_user_id() TO crm_app;
REVOKE EXECUTE ON FUNCTION app.enable_tenant_rls(regclass), app.ensure_audit_partition(date) FROM PUBLIC;

-- =============================================================================
-- Row Level Security
-- =============================================================================
SELECT app.enable_tenant_rls(t) FROM unnest(ARRAY[
  'app.members', 'app.roles', 'app.role_permissions', 'app.member_roles',
  'app.invitations', 'app.audit_log'
]::regclass[]) AS t;

-- An organization sees only itself; a user also sees organizations they belong to
-- (needed to list "my organizations" before one is selected).
ALTER TABLE platform.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON platform.tenants
  USING (id = app.current_tenant_id())
  WITH CHECK (id = app.current_tenant_id());
CREATE POLICY tenant_member_lookup ON platform.tenants FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.members m
                  WHERE m.tenant_id = platform.tenants.id
                    AND m.user_id = app.current_user_id()
                    AND m.status = 'active'));

-- Before an organization is selected a user can see their own memberships.
CREATE POLICY member_self_lookup ON app.members FOR SELECT
  USING (user_id = app.current_user_id());
