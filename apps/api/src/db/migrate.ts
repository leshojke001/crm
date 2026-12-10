import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/** apps/api/migrations, both from sources (src/db) and from the build (dist/src/db). */
export const MIGRATIONS_DIR =
  [join(__dirname, '..', '..', 'migrations'), join(__dirname, '..', '..', '..', 'migrations')].find((d) => existsSync(d)) ??
  join(__dirname, '..', '..', 'migrations');

/**
 * Applies pending SQL migrations in file-name order, each in its own transaction.
 * Applied migrations are recorded with a checksum; editing an applied file is an error.
 * Must run as the schema owner (not as the API role).
 */
export async function runMigrations(databaseUrl: string, dir = MIGRATIONS_DIR, log: (m: string) => void = console.log) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(`create table if not exists public.schema_migrations (
      name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    // Only one migrator at a time (e.g. several containers starting together).
    await client.query('select pg_advisory_lock(727274)');
    const applied = new Map(
      (await client.query<{ name: string; checksum: string }>('select name, checksum from public.schema_migrations')).rows.map((r) => [r.name, r.checksum]),
    );
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    let count = 0;
    for (const file of files) {
      const body = readFileSync(join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(body).digest('hex');
      const prev = applied.get(file);
      if (prev) {
        if (prev !== checksum) throw new Error(`Migration ${file} was changed after it was applied`);
        continue;
      }
      log(`Applying ${file}`);
      await client.query('begin');
      try {
        await client.query(body);
        await client.query('insert into public.schema_migrations (name, checksum) values ($1, $2)', [file, checksum]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(e as Error).message}`);
      }
      count++;
    }
    log(count ? `Applied ${count} migration(s)` : 'Database is up to date');
  } finally {
    await client.query('select pg_advisory_unlock(727274)').catch(() => undefined);
    await client.end();
  }
}

/**
 * Development/test convenience: creates (or updates the password of) the LOGIN role from
 * DATABASE_URL and makes it a member of crm_app. In production the DBA creates this role.
 */
export async function ensureAppLogin(migratorUrl: string, appUrl: string, log: (m: string) => void = console.log) {
  const url = new URL(appUrl);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!/^[a-z_][a-z0-9_]*$/.test(user)) throw new Error(`Unsafe role name in DATABASE_URL: ${user}`);
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const exists = (await client.query('select 1 from pg_roles where rolname = $1', [user])).rowCount;
    const pw = (await client.query<{ q: string }>('select quote_literal($1) as q', [password])).rows[0]!.q;
    await client.query(`${exists ? 'alter' : 'create'} role ${user} login nosuperuser nobypassrls noinherit password ${pw}`);
    await client.query(`alter role ${user} inherit`);
    await client.query(`grant crm_app to ${user}`);
    const db = decodeURIComponent(url.pathname.slice(1));
    if (db) await client.query(`grant connect on database "${db.replace(/"/g, '""')}" to ${user}`);
    log(`Application role "${user}" is ready`);
  } finally {
    await client.end();
  }
}
