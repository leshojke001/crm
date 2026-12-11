/** Environment for automated tests. Uses a dedicated database that global-setup recreates. */
const admin = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const url = new URL(admin);
url.pathname = '/crm_test';
export const TEST_MIGRATOR_URL = url.toString();
const appUrl = new URL(TEST_MIGRATOR_URL);
appUrl.username = 'crm_api_test';
appUrl.password = 'crm_api_test_password';
export const TEST_APP_URL = appUrl.toString();
export const TEST_ADMIN_URL = admin;

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_APP_URL,
  JWT_SECRET: 'test-secret-test-secret-test-secret-test-secret',
  MAIL_TRANSPORT: 'memory',
  APP_URL: 'http://app.test',
  CORS_ORIGINS: 'http://app.test',
  AUTH_RATE_LIMIT_PER_MINUTE: '10000',
  API_RATE_LIMIT_PER_MINUTE: '100000',
  LOGIN_MAX_FAILED_ATTEMPTS: '5',
  WORKER_ENABLED: 'false',
});
