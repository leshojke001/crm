-- =============================================================================
-- 0015 — IP telephony: Binotel and Ringostat (stage 3.4).
-- An organization connects its own PBX account. The PBX reports calls to a secret webhook address; andQ keeps a call
-- log, puts calls into the client's history, turns missed incoming calls into tasks, and starts calls from a client
-- card (click-to-call). platform.telephony_hooks lets a webhook find its organization before the tenant context is set.
-- =============================================================================

CREATE TABLE app.telephony_providers (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('binotel','ringostat')),
  is_active     boolean NOT NULL DEFAULT true,
  secret_enc    bytea NOT NULL,                           -- API keys (AES-256-GCM, JSON)
  hook_enc      bytea NOT NULL,                           -- webhook token, to show the address again
  settings      jsonb NOT NULL DEFAULT '{}',              -- Ringostat project id
  missed_tasks  boolean NOT NULL DEFAULT true,            -- a missed incoming call becomes a task
  member_id     uuid NOT NULL,                            -- responsible for calls nobody's extension took
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members,
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.members ON DELETE SET NULL (created_by)
);
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.telephony_providers FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON app.telephony_providers TO crm_app;
SELECT app.enable_tenant_rls('app.telephony_providers');

-- Employee ↔ PBX line: Binotel internal number, Ringostat SIP login / employee id / phone.
CREATE TABLE app.phone_extensions (
  tenant_id   uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  member_id   uuid NOT NULL,
  extension   text NOT NULL CHECK (length(extension) BETWEEN 1 AND 60),
  PRIMARY KEY (tenant_id, member_id),
  UNIQUE (tenant_id, extension),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE CASCADE
);
GRANT SELECT, INSERT, UPDATE, DELETE ON app.phone_extensions TO crm_app;
SELECT app.enable_tenant_rls('app.phone_extensions');

CREATE TABLE app.calls (
  tenant_id     uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  provider      text NOT NULL CHECK (provider IN ('binotel','ringostat')),
  external_id   text NOT NULL CHECK (length(external_id) <= 100),
  direction     text NOT NULL CHECK (direction IN ('in','out')),
  status        text NOT NULL CHECK (status IN ('ringing','answered','missed','no_answer')),
  phone         text NOT NULL CHECK (length(phone) <= 40),   -- the client's number as the PBX gave it
  extension     text CHECK (length(extension) <= 60),
  member_id     uuid,
  company_id    uuid,
  contact_id    uuid,
  started_at    timestamptz NOT NULL,
  wait_sec      int CHECK (wait_sec >= 0),
  talk_sec      int CHECK (talk_sec >= 0),
  recording_url text CHECK (length(recording_url) <= 2000),
  activity_id   uuid,                                       -- the entry in the client's history
  task_id       uuid,                                       -- "call back" for a missed call
  last_event    jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider, external_id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES app.members ON DELETE SET NULL (member_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES app.companies ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES app.contacts ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, activity_id) REFERENCES app.activities ON DELETE SET NULL (activity_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES app.tasks ON DELETE SET NULL (task_id)
);
CREATE INDEX ON app.calls (tenant_id, started_at DESC);
CREATE INDEX ON app.calls (tenant_id, contact_id, started_at DESC);
CREATE INDEX ON app.calls (tenant_id, company_id, started_at DESC);
CREATE INDEX calls_ringing ON app.calls (tenant_id, started_at) WHERE status = 'ringing';
CREATE TRIGGER trg_touch BEFORE UPDATE ON app.calls FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
GRANT SELECT, INSERT, UPDATE ON app.calls TO crm_app;
SELECT app.enable_tenant_rls('app.calls');

-- Finding the client by the last 9 digits of a phone number (0501234567, +380 50 123-45-67 → 501234567).
CREATE INDEX contacts_phone_tail ON app.contacts (tenant_id, right(regexp_replace(phone, '\D', '', 'g'), 9)) WHERE phone IS NOT NULL;
CREATE INDEX companies_phone_tail ON app.companies (tenant_id, right(regexp_replace(phone, '\D', '', 'g'), 9)) WHERE phone IS NOT NULL;

CREATE TABLE platform.telephony_hooks (
  token_hash   bytea PRIMARY KEY,                 -- SHA-256 of the token in the webhook address
  tenant_id    uuid NOT NULL REFERENCES platform.tenants ON DELETE CASCADE,
  provider_id  uuid NOT NULL,
  FOREIGN KEY (tenant_id, provider_id) REFERENCES app.telephony_providers ON DELETE CASCADE
);
GRANT SELECT, INSERT, DELETE ON platform.telephony_hooks TO crm_app;
ALTER TABLE platform.telephony_hooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.telephony_hooks FORCE ROW LEVEL SECURITY;
CREATE POLICY telephony_hooks_lookup ON platform.telephony_hooks FOR SELECT USING (true);
CREATE POLICY telephony_hooks_insert ON platform.telephony_hooks FOR INSERT WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY telephony_hooks_delete ON platform.telephony_hooks FOR DELETE USING (tenant_id = app.current_tenant_id());

INSERT INTO platform.permissions (code, module, description) VALUES
  ('integration.telephony.manage', 'integrations', 'Connect IP telephony (Binotel, Ringostat)');
