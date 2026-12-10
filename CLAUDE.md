# Notes for AI assistants working on this repo

- Owner writes in Russian; UI languages are Ukrainian (default) and English. Every user-facing string goes to
  `apps/web/src/i18n/{uk,en}.ts` (a test enforces identical keys and messages for API error codes).
- Never fake functionality: menu items/buttons only for features that work end-to-end; no fake data except clearly
  labelled demo data. Don't remove working features.
- Work stage by stage per docs/TASKS.md; each stage ends with passing tests, updated docs/TASKS.md and a PR.
- Database: SQL migrations in `apps/api/migrations` are the source of truth; never edit an applied migration.
  Tenant tables: `tenant_id`, PK `(tenant_id, id)`, composite FKs, `SELECT app.enable_tenant_rls(...)`, grants to `crm_app`.
  Target design: `db/reference/schema.sql`.
- New permissions: `packages/shared/src/permissions.ts` + `INSERT INTO platform.permissions` in a migration + translations.
- Requests run in one transaction with tenant context (`TenantInterceptor`); services use `DatabaseService.tx`.
- Tests: `pnpm --filter @crm/api test` (needs PostgreSQL; set `TEST_DATABASE_ADMIN_URL`), `pnpm --filter @crm/web test`,
  `pnpm typecheck`, UI smoke `node apps/web/e2e/smoke.mjs`.
