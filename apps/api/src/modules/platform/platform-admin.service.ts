import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { adminLog, users } from '../../db/schema';
import { currentAuth } from '../../common/request-context';

/** Who may open the platform owner's panel, and the record of what they changed there. */
@Injectable()
export class PlatformAdminService {
  constructor(@Inject(ENV) private readonly env: Env, private readonly db: DatabaseService) {}

  /** A user is a platform admin if flagged in the database or listed in PLATFORM_ADMIN_EMAILS (verified e-mail only). */
  async isAdmin(userId: string): Promise<boolean> {
    const [u] = await this.db.tx
      .select({ email: users.email, flag: users.isPlatformAdmin, verified: users.emailVerifiedAt })
      .from(users).where(eq(users.id, userId));
    if (!u) return false;
    return u.flag || (!!u.verified && this.env.platformAdminEmails.includes(u.email.toLowerCase()));
  }

  /** Records an admin action; without a signed-in user (background checks) it is logged as the system. */
  async log(action: string, tenantId: string | null, details: Record<string, unknown>, system = false) {
    await this.db.tx.insert(adminLog).values({ userId: system ? null : currentAuth().userId, tenantId, action, details });
  }
}
