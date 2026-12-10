import { loadEnv } from './env';

const base = { DATABASE_URL: 'postgres://a:b@localhost/db', JWT_SECRET: 'x'.repeat(32) };

describe('loadEnv', () => {
  it('applies safe defaults', () => {
    const env = loadEnv({ ...base });
    expect(env).toMatchObject({ NODE_ENV: 'development', COOKIE_SECURE: false, MAIL_TRANSPORT: 'log', corsOrigins: ['http://localhost:5173'] });
  });
  it('rejects a short JWT secret', () => {
    expect(() => loadEnv({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });
  it('enforces production rules', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/MAIL_TRANSPORT/);
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp' })).toThrow(/SMTP_URL/);
    const env = loadEnv({ ...base, NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtp://x' });
    expect(env.COOKIE_SECURE).toBe(true);
    expect(() => loadEnv({ ...base, NODE_ENV: 'development', MAIL_TRANSPORT: 'memory' })).toThrow(/tests only/);
  });
});
