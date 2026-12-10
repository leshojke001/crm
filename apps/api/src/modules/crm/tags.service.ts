import { Injectable } from '@nestjs/common';
import { and, count, eq, inArray, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { createTagSchema, updateTagSchema } from '@crm/shared';
import { DatabaseService } from '../../db/database.service';
import { companyTags, contactTags, tags } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class TagsService {
  constructor(private readonly db: DatabaseService, private readonly audit: AuditService) {}

  async list() {
    const tx = this.db.tx;
    const rows = await tx.select().from(tags).orderBy(sql`lower(${tags.name})`);
    const c1 = await tx.select({ id: companyTags.tagId, n: count() }).from(companyTags).groupBy(companyTags.tagId);
    const c2 = await tx.select({ id: contactTags.tagId, n: count() }).from(contactTags).groupBy(contactTags.tagId);
    const n = (list: { id: string; n: number }[], id: string) => list.find((x) => x.id === id)?.n ?? 0;
    return rows.map((t) => ({ ...t, usage: n(c1, t.id) + n(c2, t.id) }));
  }

  async create(input: z.output<typeof createTagSchema>) {
    await this.assertNameFree(input.name);
    const [row] = await this.db.tx.insert(tags).values({ ...input, tenantId: currentMember().tenantId }).returning();
    await this.audit.record({ action: 'tag.created', entityType: 'tag', entityId: row!.id, changes: { name: row!.name } });
    return row!;
  }

  async update(id: string, input: z.output<typeof updateTagSchema>) {
    const before = await this.get(id);
    if (input.name && input.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(input.name, id);
    const [row] = await this.db.tx.update(tags).set(input).where(eq(tags.id, id)).returning();
    return row!;
  }

  async remove(id: string) {
    const tag = await this.get(id);
    await this.db.tx.delete(tags).where(eq(tags.id, id)); // links are removed by FK cascade
    await this.audit.record({ action: 'tag.deleted', entityType: 'tag', entityId: id, changes: { name: tag.name } });
  }

  /** Throws unless every id is a tag of this organization. */
  async assertExist(ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return unique;
    const [{ n }] = (await this.db.tx.select({ n: count() }).from(tags).where(inArray(tags.id, unique))) as [{ n: number }];
    if (n !== unique.length) throw Errors.badRequest('tag_not_found');
    return unique;
  }

  private async get(id: string) {
    const [row] = await this.db.tx.select().from(tags).where(eq(tags.id, id));
    if (!row) throw Errors.notFound('tag_not_found');
    return row;
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const [dup] = await this.db.tx.select({ id: tags.id }).from(tags)
      .where(and(sql`lower(${tags.name}) = lower(${name})`, exceptId ? ne(tags.id, exceptId) : undefined));
    if (dup) throw Errors.conflict('tag_name_taken');
  }
}
