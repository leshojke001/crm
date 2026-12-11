import { Body, Controller, Get, Patch } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { updateProfileSchema } from '@crm/shared';
import { NoTenant } from '../../common/decorators';
import { Errors } from '../../common/errors';
import { currentAuth } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { DatabaseService } from '../../db/database.service';
import { users } from '../../db/schema';
import { OrganizationsService } from '../organizations/organizations.service';
import { AccessService } from '../roles/access.service';
import { PlatformAdminService } from '../platform/platform-admin.service';

const profileColumns = {
  id: users.id, email: users.email, fullName: users.fullName, phone: users.phone, locale: users.locale,
  emailVerified: users.emailVerifiedAt, createdAt: users.createdAt,
};

@Controller('me')
@NoTenant()
export class MeController {
  constructor(
    private readonly db: DatabaseService,
    private readonly orgs: OrganizationsService,
    private readonly access: AccessService,
    private readonly platformAdmins: PlatformAdminService,
  ) {}

  /** Everything the web app needs after sign-in: profile, organizations, and rights in the selected one. */
  @Get()
  async me() {
    const auth = currentAuth();
    const [user] = await this.db.tx.select(profileColumns).from(users).where(eq(users.id, auth.userId));
    if (!user) throw Errors.unauthorized('user_not_found');
    const organizations = await this.orgs.listMine(auth.userId);
    let current = null;
    if (auth.tenantId && organizations.some((o) => o.id === auth.tenantId)) {
      await this.db.setContext(this.db.tx, { tenantId: auth.tenantId, userId: auth.userId });
      const member = await this.access.loadMember(auth.userId, auth.tenantId);
      if (member) {
        current = {
          organization: organizations.find((o) => o.id === auth.tenantId)!,
          memberId: member.id,
          isOwner: member.isOwner,
          permissions: [...member.permissions].sort(),
          scopes: Object.fromEntries(member.scopes),
          features: [...member.features].sort(),
        };
      }
    }
    const platformAdmin = await this.platformAdmins.isAdmin(auth.userId);
    return { user: { ...user, emailVerified: !!user.emailVerified, platformAdmin }, organizations, current };
  }

  @Patch()
  async update(@Body(new ZodPipe(updateProfileSchema)) body: z.output<typeof updateProfileSchema>) {
    const [user] = await this.db.tx.update(users).set(body).where(eq(users.id, currentAuth().userId)).returning(profileColumns);
    return { ...user!, emailVerified: !!user!.emailVerified };
  }
}
