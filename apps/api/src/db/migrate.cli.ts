import { ensureAppLogin, runMigrations } from './migrate';

async function main() {
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!migratorUrl) throw new Error('DATABASE_MIGRATOR_URL is required (schema owner connection)');
  await runMigrations(migratorUrl);
  if (process.env.DB_ENSURE_APP_LOGIN === 'true') {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required with DB_ENSURE_APP_LOGIN=true');
    await ensureAppLogin(migratorUrl, process.env.DATABASE_URL);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
