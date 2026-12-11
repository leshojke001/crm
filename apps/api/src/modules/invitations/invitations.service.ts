import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { createInvitationSchema } from '@crm/shared';
import { ENV, Env } from '../../config/env';
import { DatabaseService } from '../../db/database.service';
import { invitations, memberRoles, members, roles, tenants, users } from '../../db/schema';
import { Errors } from '../../common/errors';
import { currentMember } from '../../common/request-context';
import { hashToken, newToken } from '../../common/tokens';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { BillingService } from '../platform/billing.service';
import { AccessService } from '../roles/access.service';

const TTL_MS = 7 * 86400_000;

const columns = {
  id: invitations.id, email: invitations.email, roleIds: invitations.roleIds, position: invitations.position,
  expiresAt: invitations.expiresAt, createdAt: invitations.createdAt, invitedBy: invitations.invitedBy,
};

@Injectable()
export class InvitationsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly billing: BillingService,
  ) {}

  /** Pending (not accepted, not revoked) invitations, including expired ones so they can be resent. */
  listPending() {
    return this.db.tx.select(columns).from(invitations)
      .where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .orderBy(desc(invitations.createdAt));
  }

  async create(input: z.output<typeof createInvitationSchema>) {
    const actor = currentMember();
    const tx = this.db.tx;
    const roleIds = [...new Set(input.roleIds)];
    this.access.assertCanGrant(actor, await this.access.grantsOfRoles(roleIds));

    const [existing] = await tx.select({ status: members.status }).from(members)
      .innerJoin(users, eq(users.id, members.userId)).where(eq(users.email, input.email));
    if (existing?.status === 'active') throw Errors.conflict('already_member');
    const [pending] = await tx.select({ id: invitations.id }).from(invitations)
      .where(and(eq(invitations.email, input.email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
    if (pending) throw Errors.conflict('invitation_pending');
    await this.billing.assertMemberCapacity(actor.tenantId);

    const token = newToken();
    const [inv] = await tx.insert(invitations).values({
      tenantId: actor.tenantId, email: input.email, roleIds, position: input.position ?? null,
      tokenHash: hashToken(token), invitedBy: actor.id, expiresAt: new Date(Date.now() + TTL_MS),
    }).returning(columns);
    const roleNames = (await tx.select({ name: roles.name }).from(roles).where(inArray(roles.id, roleIds))).map((r) => r.name);
    await this.audit.record({ action: 'invitation.created', entityType: 'invitation', entityId: inv!.id, changes: { email: input.email, roles: roleNames } });
    return { invitation: inv!, ...(await this.deliver(inv!.email, token)) };
  }

  async resend(id: string) {
    const tx = this.db.tx;
    const [inv] = await tx.select(columns).from(invitations)
      .where(and(eq(invitations.id, id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
    if (!inv) throw Errors.notFound('invitation_not_found');
    const token = newToken();
    const [updated] = await tx.update(invitations)
      .set({ tokenHash: hashToken(token), expiresAt: new Date(Date.now() + TTL_MS) })
      .where(eq(invitations.id, id)).returning(columns);
    await this.audit.record({ action: 'invitation.resent', entityType: 'invitation', entityId: id });
    return { invitation: updated!, ...(await this.deliver(inv.email, token)) };
  }

  async revoke(id: string) {
    const [inv] = await this.db.tx.update(invitations).set({ revokedAt: new Date() })
      .where(and(eq(invitations.id, id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .returning({ id: invitations.id });
    if (!inv) throw Errors.notFound('invitation_not_found');
    await this.audit.record({ action: 'invitation.revoked', entityType: 'invitation', entityId: id });
  }

  /** Public: what the invitation link is about, so the web app can show it before sign-in. */
  async preview(tenantId: string, token: string) {
    const tx = this.db.tx;
    await this.db.setContext(tx, { tenantId });
    const [inv] = await tx.select().from(invitations).where(eq(invitations.tokenHash, hashToken(token)));
    if (!inv) throw Errors.notFound('invitation_invalid');
    const [org] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
    const [account] = await tx.select({ id: users.id }).from(users).where(eq(users.email, inv.email));
    const status = inv.revokedAt ? 'revoked' : inv.acceptedAt ? 'accepted' : inv.expiresAt <= new Date() ? 'expired' : 'valid';
    return { organizationName: org?.name ?? '', email: inv.email, status, expiresAt: inv.expiresAt, accountExists: !!account };
  }

  /** The signed-in user accepts; their e-mail must match the invited one. */
  async accept(userId: string, tenantId: string, token: string) {
    const tx = this.db.tx;
    await this.db.setContext(tx, { tenantId, userId });
    const [inv] = await tx.select().from(invitations).where(and(
      eq(invitations.tokenHash, hashToken(token)), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date()),
    )).for('update');
    if (!inv) throw Errors.badRequest('invitation_invalid');
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user || user.email.toLowerCase() !== inv.email.toLowerCase()) throw Errors.forbidden('invitation_email_mismatch');

    let [member] = await tx.select().from(members).where(eq(members.userId, userId));
    if (member?.status === 'active') {
      await tx.update(invitations).set({ acceptedAt: new Date(), acceptedMemberId: member.id }).where(eq(invitations.id, inv.id));
      return { tenantId, memberId: member.id };
    }
    await this.billing.assertMemberCapacity(tenantId);
    if (member) {
      [member] = await tx.update(members).set({ status: 'active', position: inv.position ?? member.position, invitedBy: inv.invitedBy, joinedAt: new Date() })
        .where(eq(members.id, member.id)).returning();
      await tx.delete(memberRoles).where(eq(memberRoles.memberId, member!.id));
    } else {
      [member] = await tx.insert(members).values({
        tenantId, userId, status: 'active', position: inv.position, invitedBy: inv.invitedBy, joinedAt: new Date(),
      }).returning();
    }
    // Roles deleted after the invitation was sent are skipped; the member then gets the basic employee role.
    let roleIds = inv.roleIds.length
      ? (await tx.select({ id: roles.id }).from(roles).where(inArray(roles.id, inv.roleIds))).map((r) => r.id)
      : [];
    if (!roleIds.length) roleIds = (await tx.select({ id: roles.id }).from(roles).where(eq(roles.systemKey, 'employee'))).map((r) => r.id);
    if (roleIds.length) await tx.insert(memberRoles).values(roleIds.map((roleId) => ({ tenantId, memberId: member!.id, roleId })));
    await tx.update(invitations).set({ acceptedAt: new Date(), acceptedMemberId: member!.id }).where(eq(invitations.id, inv.id));
    // The token arrived at this address, which proves the user owns it.
    if (!user.emailVerifiedAt) await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId));
    await this.audit.record({ tenantId, actorId: member!.id, action: 'invitation.accepted', entityType: 'member', entityId: member!.id, changes: { email: inv.email } });
    return { tenantId, memberId: member!.id };
  }

  private async deliver(email: string, token: string) {
    const actor = currentMember();
    const tx = this.db.tx;
    const [org] = await tx.select({ name: tenants.name, locale: tenants.defaultLocale }).from(tenants).where(eq(tenants.id, actor.tenantId));
    const [inviter] = await tx.select({ name: users.fullName }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.id, actor.id));
    const inviteUrl = `${this.env.APP_URL}/invite?org=${actor.tenantId}&token=${token}`;
    const emailSent = await this.mail.trySend(email, org?.locale ?? 'uk', { kind: 'invitation', organization: org?.name ?? '', inviter: inviter?.name ?? '', url: inviteUrl });
    return { inviteUrl, emailSent };
  }
}
