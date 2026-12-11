import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, Env } from '../config/env';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface DbContext {
  tenantId?: string | null;
  userId?: string | null;
  /** Platform admin requests may read across organizations (RLS policies check app.is_platform_admin()). */
  platformAdmin?: boolean;
}

/**
 * All data access goes through transactions that carry the tenant context.
 * Row Level Security in PostgreSQL reads app.tenant_id / app.user_id, which are set
 * with set_config(..., is_local = true) and therefore vanish when the transaction ends,
 * so a pooled connection can never leak one tenant's context into another request.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool: Pool;
  readonly db: Db;
  private readonly als = new AsyncLocalStorage<Tx>();

  constructor(@Inject(ENV) private readonly env: Env) {
    this.pool = new Pool({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX, application_name: 'crm-api' });
    this.pool.on('error', (err) => this.logger.error(`Idle client error: ${err.message}`));
    this.db = drizzle(this.pool, { schema });
  }

  /** Runs fn in a transaction with the given tenant/user context. Nested calls reuse the outer transaction. */
  async transaction<T>(ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const current = this.als.getStore();
    if (current) {
      await this.setContext(current, ctx);
      return fn(current);
    }
    return this.db.transaction(async (tx) => {
      await this.setContext(tx, ctx);
      return this.als.run(tx, () => fn(tx));
    });
  }

  /** Changes the context of the current transaction (e.g. after creating a new organization). */
  async setContext(tx: Tx, ctx: DbContext): Promise<void> {
    await tx.execute(
      sql`select set_config('app.tenant_id', ${ctx.tenantId ?? ''}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true),
                 set_config('app.platform_admin', ${ctx.platformAdmin ? 'on' : ''}, true)`,
    );
  }

  /** The transaction opened for the current request. */
  get tx(): Tx {
    const tx = this.als.getStore();
    if (!tx) throw new Error('No active database transaction in this context');
    return tx;
  }

  /** Refuses to run with a role that would bypass Row Level Security. */
  async assertSafeRole(): Promise<void> {
    const { rows } = await this.pool.query<{ rolsuper: boolean; rolbypassrls: boolean; current_user: string }>(
      'select current_user, rolsuper, rolbypassrls from pg_roles where rolname = current_user',
    );
    const role = rows[0];
    if (role && (role.rolsuper || role.rolbypassrls)) {
      const msg = `Database role "${role.current_user}" is SUPERUSER or BYPASSRLS: tenant isolation would not be enforced.`;
      if (!this.env.ALLOW_PRIVILEGED_DB_ROLE) throw new Error(`${msg} Use a role that is a member of crm_app.`);
      this.logger.warn(msg);
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
