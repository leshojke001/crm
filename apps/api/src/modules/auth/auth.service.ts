import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { loginSchema, registerSchema } from '@crm/shared';
import { ENV, Env } from '../../config/env';
import { DatabaseService, Tx } from '../../db/database.service';
import { members, refreshTokens, users, userTokens } from '../../db/schema';
import { Errors } from '../../common/errors';
import { hashToken, newToken } from '../../common/tokens';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { JwtService } from './jwt.service';
import { PasswordService } from './password.service';

export interface ClientMeta { ip?: string; userAgent?: string }
export interface SessionResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  tenantId: string | null;
}

const VERIFY_TTL_MS = 48 * 3600_000;
const RESET_TTL_MS = 3600_000;

@Injectable()
export class AuthService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly passwords: PasswordService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly organizations: OrganizationsService,
  ) {}

  async register(input: z.output<typeof registerSchema>, meta: ClientMeta): Promise<SessionResult> {
    const passwordHash = await this.passwords.hash(input.password);
    const verifyToken = newToken();
    const result = await this.db.transaction({}, async (tx) => {
      const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email));
      if (existing) throw Errors.conflict('email_taken');
      const [user] = await tx
        .insert(users)
        .values({ email: input.email, passwordHash, fullName: input.fullName, locale: input.locale, passwordChangedAt: new Date() })
        .returning({ id: users.id });
      await tx.insert(userTokens).values({
        userId: user!.id, purpose: 'verify_email', tokenHash: hashToken(verifyToken), expiresAt: new Date(Date.now() + VERIFY_TTL_MS),
      });
      let tenantId: string | null = null;
      if (input.organization) {
        tenantId = (await this.organizations.create(user!.id, input.organization)).id;
        await this.db.setContext(tx, {});
      }
      return this.createSession(tx, user!.id, tenantId, meta);
    });
    await this.mail.trySend(input.email, input.locale, {
      kind: 'verify_email', name: input.fullName, url: `${this.env.APP_URL}/verify-email?token=${verifyToken}`,
    });
    return result;
  }

  async login(input: z.output<typeof loginSchema>, meta: ClientMeta): Promise<SessionResult> {
    const [user] = await this.db.db.select().from(users).where(eq(users.email, input.email));
    if (user?.lockedUntil && user.lockedUntil > new Date()) throw Errors.tooMany('account_locked');
    const ok = await this.passwords.verify(user?.passwordHash, input.password);
    if (!user || !ok) {
      if (user) {
        // Persisted outside any request transaction so that the failure is counted even though we throw.
        await this.db.db
          .update(users)
          .set({
            failedLogins: sql`${users.failedLogins} + 1`,
            lockedUntil: sql`case when ${users.failedLogins} + 1 >= ${this.env.LOGIN_MAX_FAILED_ATTEMPTS}
              then now() + make_interval(mins => ${this.env.LOGIN_LOCK_MINUTES}) else null end`,
          })
          .where(eq(users.id, user.id));
      }
      throw Errors.unauthorized('invalid_credentials');
    }

    return this.db.transaction({ userId: user.id }, async (tx) => {
      await tx.update(users).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, user.id));
      const tenantId = await this.pickTenant(tx, user.id, input.tenantId);
      const session = await this.createSession(tx, user.id, tenantId, meta);
      if (tenantId) await this.recordInTenant(tx, user.id, tenantId, 'auth.login');
      return session;
    });
  }

  /** Rotates the refresh token. Presenting an already rotated token revokes the whole session (token theft). */
  async refresh(rawToken: string | undefined, meta: ClientMeta): Promise<SessionResult> {
    if (!rawToken) throw Errors.unauthorized('session_missing');
    const hash = hashToken(rawToken);
    const outcome = await this.db.transaction({}, async (tx) => {
      const [row] = await tx.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, hash)).for('update');
      if (!row) return { error: 'session_invalid' as const };
      if (row.revokedAt) {
        if (row.replacedBy) {
          await tx.update(refreshTokens).set({ revokedAt: new Date() })
            .where(and(eq(refreshTokens.familyId, row.familyId), isNull(refreshTokens.revokedAt)));
          return { error: 'session_reused' as const };
        }
        return { error: 'session_revoked' as const };
      }
      if (row.expiresAt <= new Date()) return { error: 'session_expired' as const };

      await this.db.setContext(tx, { userId: row.userId });
      const tenantId = row.tenantId ? await this.pickTenant(tx, row.userId, row.tenantId, false) : null;
      const session = await this.createSession(tx, row.userId, tenantId, meta, row.familyId);
      await tx.update(refreshTokens).set({ revokedAt: new Date(), replacedBy: session.refreshId })
        .where(eq(refreshTokens.id, row.id));
      return { session };
    });
    // The family revocation above must be committed, so errors are raised after the transaction.
    if ('error' in outcome) throw Errors.unauthorized(outcome.error);
    return outcome.session;
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    await this.db.transaction({}, async (tx) => {
      const [row] = await tx.select({ familyId: refreshTokens.familyId }).from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, hashToken(rawToken)));
      if (row) await tx.update(refreshTokens).set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.familyId, row.familyId), isNull(refreshTokens.revokedAt)));
    });
  }

  async switchTenant(userId: string, sessionId: string, tenantId: string) {
    return this.db.transaction({ userId }, async (tx) => {
      const chosen = await this.pickTenant(tx, userId, tenantId, false);
      if (chosen !== tenantId) throw Errors.forbidden('membership_inactive');
      await tx.update(refreshTokens).set({ tenantId })
        .where(and(eq(refreshTokens.familyId, sessionId), eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
      const { token, expiresIn } = await this.jwt.sign({ userId, tenantId, sessionId });
      return { accessToken: token, expiresIn, tenantId };
    });
  }

  async verifyEmail(rawToken: string): Promise<void> {
    await this.db.transaction({}, async (tx) => {
      const row = await this.consumeToken(tx, rawToken, 'verify_email');
      await tx.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, row.userId), isNull(users.emailVerifiedAt)));
    });
  }

  async resendVerification(userId: string): Promise<void> {
    const token = newToken();
    const user = await this.db.transaction({ userId }, async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.id, userId));
      if (!u || u.emailVerifiedAt) return null;
      await tx.update(userTokens).set({ usedAt: new Date() })
        .where(and(eq(userTokens.userId, userId), eq(userTokens.purpose, 'verify_email'), isNull(userTokens.usedAt)));
      await tx.insert(userTokens).values({ userId, purpose: 'verify_email', tokenHash: hashToken(token), expiresAt: new Date(Date.now() + VERIFY_TTL_MS) });
      return u;
    });
    if (user) await this.mail.trySend(user.email, user.locale, { kind: 'verify_email', name: user.fullName, url: `${this.env.APP_URL}/verify-email?token=${token}` });
  }

  /** Always succeeds from the caller's point of view, so it cannot be used to discover accounts. */
  async forgotPassword(email: string): Promise<void> {
    const token = newToken();
    const user = await this.db.transaction({}, async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.email, email));
      if (!u) return null;
      await tx.update(userTokens).set({ usedAt: new Date() })
        .where(and(eq(userTokens.userId, u.id), eq(userTokens.purpose, 'reset_password'), isNull(userTokens.usedAt)));
      await tx.insert(userTokens).values({ userId: u.id, purpose: 'reset_password', tokenHash: hashToken(token), expiresAt: new Date(Date.now() + RESET_TTL_MS) });
      return u;
    });
    if (user) await this.mail.trySend(user.email, user.locale, { kind: 'reset_password', name: user.fullName, url: `${this.env.APP_URL}/reset-password?token=${token}` });
  }

  async resetPassword(rawToken: string, password: string): Promise<void> {
    const passwordHash = await this.passwords.hash(password);
    await this.db.transaction({}, async (tx) => {
      const row = await this.consumeToken(tx, rawToken, 'reset_password');
      await tx.update(users).set({
        passwordHash, passwordChangedAt: new Date(), failedLogins: 0, lockedUntil: null,
        // the link was opened from the mailbox, which proves ownership of the address
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
      }).where(eq(users.id, row.userId));
      await tx.update(refreshTokens).set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.userId, row.userId), isNull(refreshTokens.revokedAt)));
    });
  }

  async changePassword(userId: string, sessionId: string, current: string, next: string): Promise<void> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user || !(await this.passwords.verify(user.passwordHash, current))) throw Errors.badRequest('current_password_invalid');
    const passwordHash = await this.passwords.hash(next);
    await this.db.transaction({ userId }, async (tx) => {
      await tx.update(users).set({ passwordHash, passwordChangedAt: new Date() }).where(eq(users.id, userId));
      // other devices are signed out; the current session stays
      await tx.update(refreshTokens).set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.userId, userId), ne(refreshTokens.familyId, sessionId), isNull(refreshTokens.revokedAt)));
    });
  }

  // ---------------------------------------------------------------------------

  /** Returns the organization for the session: the requested one, else the last used, else the first. */
  private async pickTenant(tx: Tx, userId: string, requested?: string | null, fallback = true): Promise<string | null> {
    await this.db.setContext(tx, { userId });
    const active = await tx.select({ tenantId: members.tenantId }).from(members)
      .where(and(eq(members.userId, userId), eq(members.status, 'active')))
      .orderBy(members.createdAt);
    const ids = new Set(active.map((m) => m.tenantId));
    if (requested && ids.has(requested)) return requested;
    if (!fallback) return null;
    const [last] = await tx.select({ tenantId: refreshTokens.tenantId }).from(refreshTokens)
      .where(and(eq(refreshTokens.userId, userId), isNotNull(refreshTokens.tenantId)))
      .orderBy(desc(refreshTokens.createdAt)).limit(1);
    if (last?.tenantId && ids.has(last.tenantId)) return last.tenantId;
    return active[0]?.tenantId ?? null;
  }

  private async createSession(tx: Tx, userId: string, tenantId: string | null, meta: ClientMeta, familyId: string = randomUUID()) {
    const refreshToken = newToken();
    const refreshExpiresAt = new Date(Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 86400_000);
    const [row] = await tx.insert(refreshTokens).values({
      userId, tenantId, familyId, tokenHash: hashToken(refreshToken), expiresAt: refreshExpiresAt,
      userAgent: meta.userAgent?.slice(0, 500) ?? null, ip: meta.ip ?? null,
    }).returning({ id: refreshTokens.id });
    const { token, expiresIn } = await this.jwt.sign({ userId, tenantId, sessionId: familyId });
    return { accessToken: token, expiresIn, refreshToken, refreshExpiresAt, tenantId, refreshId: row!.id };
  }

  private async consumeToken(tx: Tx, rawToken: string, purpose: 'verify_email' | 'reset_password') {
    const [row] = await tx.select().from(userTokens).where(and(
      eq(userTokens.tokenHash, hashToken(rawToken)), eq(userTokens.purpose, purpose),
      isNull(userTokens.usedAt), gt(userTokens.expiresAt, new Date()),
    )).for('update');
    if (!row) throw Errors.badRequest('token_invalid_or_expired');
    await tx.update(userTokens).set({ usedAt: new Date() }).where(eq(userTokens.id, row.id));
    return row;
  }

  private async recordInTenant(tx: Tx, userId: string, tenantId: string, action: string) {
    await this.db.setContext(tx, { tenantId, userId });
    const [m] = await tx.select({ id: members.id }).from(members).where(eq(members.userId, userId));
    await this.audit.record({ tenantId, actorId: m?.id ?? null, action, entityType: 'user', entityId: userId });
    await this.db.setContext(tx, { userId });
  }
}
