import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Connection of the API: a LOGIN role that is a member of crm_app (NOBYPASSRLS). */
    DATABASE_URL: z.string().url(),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(20),
    /** Allows running the API as a superuser / BYPASSRLS role. Never in production. */
    ALLOW_PRIVILEGED_DB_ROLE: bool.default(false),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** Public URL of the web app, used in links inside e-mails. */
    APP_URL: z.string().url().default('http://localhost:5173'),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    COOKIE_SECURE: bool.optional(),
    TRUST_PROXY: bool.default(false),
    /** smtp: send via SMTP_URL; log: print e-mails to the API log (development only); memory: keep in memory (tests only). */
    MAIL_TRANSPORT: z.enum(['smtp', 'log', 'memory']).default('log'),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('andQ <no-reply@localhost>'),
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
    LOGIN_MAX_FAILED_ATTEMPTS: z.coerce.number().int().positive().default(10),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
    /** Key for secrets kept in the database (webhook signing secrets). Default: derived from JWT_SECRET. */
    DATA_ENCRYPTION_KEY: z.string().min(32, 'DATA_ENCRYPTION_KEY must be at least 32 characters').optional(),
    /** Public address of the API for callbacks from payment providers (…/api/v1/…). Default: APP_URL (the web app proxies /api). */
    PUBLIC_API_URL: z.string().url().optional(),
    MONOBANK_API_URL: z.string().url().default('https://api.monobank.ua'),
    NOVAPOSHTA_API_URL: z.string().url().default('https://api.novaposhta.ua/v2.0/json/'),
    UKRPOSHTA_API_URL: z.string().url().default('https://www.ukrposhta.ua/'),
    BINOTEL_API_URL: z.string().url().default('https://api.binotel.com/api/4.0/'),
    RINGOSTAT_API_URL: z.string().url().default('https://api.ringostat.net/'),
    /** Background jobs in this process (webhook delivery, parcel tracking). Turn off on extra API replicas if you run a separate worker. */
    WORKER_ENABLED: bool.default(true),
    /** Comma-separated e-mails of platform owners (admin panel: plans, organizations). Also settable per user in the database. */
    PLATFORM_ADMIN_EMAILS: z.string().default(''),
    /** Webhooks to private / local addresses (development only; refused in production). */
    WEBHOOKS_ALLOW_PRIVATE: bool.optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (env.MAIL_TRANSPORT !== 'smtp') ctx.addIssue({ code: 'custom', path: ['MAIL_TRANSPORT'], message: 'must be smtp in production' });
      if (env.WEBHOOKS_ALLOW_PRIVATE) ctx.addIssue({ code: 'custom', path: ['WEBHOOKS_ALLOW_PRIVATE'], message: 'not allowed in production' });
      if (env.ALLOW_PRIVILEGED_DB_ROLE) ctx.addIssue({ code: 'custom', path: ['ALLOW_PRIVILEGED_DB_ROLE'], message: 'not allowed in production' });
    }
    if (env.MAIL_TRANSPORT === 'smtp' && !env.SMTP_URL) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'required when MAIL_TRANSPORT=smtp' });
    }
    if (env.MAIL_TRANSPORT === 'memory' && env.NODE_ENV !== 'test') {
      ctx.addIssue({ code: 'custom', path: ['MAIL_TRANSPORT'], message: 'memory transport is for tests only' });
    }
  });

export type Env = z.infer<typeof envSchema> & { COOKIE_SECURE: boolean; WEBHOOKS_ALLOW_PRIVATE: boolean; corsOrigins: string[]; platformAdminEmails: string[] };

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const env = parsed.data;
  return {
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    WEBHOOKS_ALLOW_PRIVATE: env.WEBHOOKS_ALLOW_PRIVATE ?? env.NODE_ENV !== 'production',
    corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    platformAdminEmails: env.PLATFORM_ADMIN_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  };
}

export const ENV = Symbol('ENV');
