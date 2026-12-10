import { Client } from 'pg';
import { ensureAppLogin, runMigrations } from '../src/db/migrate';
import { TEST_ADMIN_URL, TEST_APP_URL, TEST_MIGRATOR_URL } from './test-env';

export default async function globalSetup() {
  const admin = new Client({ connectionString: TEST_ADMIN_URL });
  await admin.connect();
  await admin.query('drop database if exists crm_test with (force)');
  await admin.query('create database crm_test');
  await admin.end();
  await runMigrations(TEST_MIGRATOR_URL, undefined, () => undefined);
  await ensureAppLogin(TEST_MIGRATOR_URL, TEST_APP_URL, () => undefined);
}
