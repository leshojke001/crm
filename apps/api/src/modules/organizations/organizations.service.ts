import { Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { SYSTEM_ROLES, type createOrganizationSchema, type updateOrganizationSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { memberRoles, members, rolePermissions, roles, tenants } from '../../db/schema';
import { Errors } from '../../common/errors';
import { BillingService } from '../platform/billing.service';
import { AuditService } from '../audit/audit.service';
import { slugify } from './slug';

const publicColumns = {
  id: tenants.id, slug: tenants.slug, name: tenants.name, status: tenants.status, baseCurrency: tenants.baseCurrency,
  defaultLocale: tenants.defaultLocale, timezone: tenants.timezone, countryCode: tenants.countryCode, createdAt: tenants.createdAt,
};

@Injectable()
export class OrganizationsService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService, private readonly billing: BillingService) {}

  /** Creates an organization with its system roles and makes the user its owner. Runs in the current transaction. */
  async create(userId: string, input: z.output<typeof createOrganizationSchema>) {
    const tx = this.db.tx;
    const tenantId = randomUUID();
    await this.db.setContext(tx, { tenantId, userId });

    const base = input.slug ?? slugify(input.name);
    let tenant: Awaited<ReturnType<typeof this.insertTenant>>;
    for (let attempt = 0; attempt < 6 && !tenant; attempt++) {
      const slug = attempt === 0 ? base : `${base.slice(0, 33)}-${randomBytes(3).toString('hex')}`;
      tenant = await this.insertTenant(tenantId, slug, input);
      if (!tenant && input.slug) throw Errors.conflict('slug_taken');
    }
    if (!tenant) throw Errors.conflict('slug_taken');

    const [admin] = await tx.insert(roles).values({ tenantId, name: 'Administrator', systemKey: 'admin' }).returning({ id: roles.id });
    const [employee] = await tx.insert(roles).values({ tenantId, name: 'Employee', systemKey: 'employee' }).returning({ id: roles.id });
    await tx.insert(rolePermissions).values(
      SYSTEM_ROLES.employee.permissions.map((permissionCode) => ({
        tenantId, roleId: employee!.id, permissionCode, scope: SYSTEM_ROLES.employee.scopes[permissionCode] ?? 'all',
      })),
    );
    await tx.execute(sql`SELECT app.seed_default_pipeline(${tenantId}::uuid, ${input.defaultLocale})`);
    await tx.execute(sql`SELECT app.seed_inventory(${tenantId}::uuid, ${input.defaultLocale})`);
    const [owner] = await tx.insert(members)
      .values({ tenantId, userId, status: 'active', isOwner: true, joinedAt: new Date() })
      .returning({ id: members.id });
    await tx.insert(memberRoles).values({ tenantId, memberId: owner!.id, roleId: admin!.id });
    await this.billing.startDefault(tenantId);
    await this.audit.record({ tenantId, actorId: owner!.id, action: 'organization.created', entityType: 'organization', entityId: tenantId, changes: { name: input.name } });
    return tenant;
  }

  /** Inserts inside a savepoint so that a slug collision does not abort the outer transaction. */
  private async insertTenant(id: string, slug: string, input: z.output<typeof createOrganizationSchema>) {
    try {
      return await this.db.tx.transaction(async (sp) => {
        const [row] = await sp.insert(tenants).values({
          id, slug, name: input.name, baseCurrency: input.baseCurrency, defaultLocale: input.defaultLocale,
          timezone: input.timezone, countryCode: input.countryCode ?? 'UA',
        }).returning(publicColumns);
        return row;
      });
    } catch (e) {
      const pg = (e as { cause?: { code?: string; constraint?: string } }).cause ?? (e as { code?: string; constraint?: string });
      if (pg.code === '23505' && pg.constraint === 'tenants_slug_key') return undefined;
      throw e;
    }
  }

  async listMine(userId: string) {
    return this.db.tx
      .select({ ...publicColumns, isOwner: members.isOwner })
      .from(members)
      .innerJoin(tenants, eq(tenants.id, members.tenantId))
      .where(and(eq(members.userId, userId), eq(members.status, 'active')))
      .orderBy(tenants.name);
  }

  async getCurrent(tenantId: string) {
    const [t] = await this.db.tx.select(publicColumns).from(tenants).where(eq(tenants.id, tenantId));
    if (!t) throw Errors.notFound();
    return t;
  }

  async update(tenantId: string, input: z.output<typeof updateOrganizationSchema>) {
    const before = await this.getCurrent(tenantId);
    const [after] = await this.db.tx.update(tenants).set(input).where(eq(tenants.id, tenantId)).returning(publicColumns);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of Object.keys(input) as (keyof typeof input)[]) {
      if (before[k] !== after![k]) changes[k] = { from: before[k], to: after![k] };
    }
    if (Object.keys(changes).length) await this.audit.record({ action: 'organization.updated', entityType: 'organization', entityId: tenantId, changes });
    return after!;
  }
}
