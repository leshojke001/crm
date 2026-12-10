import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import {
  changePasswordSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, switchTenantSchema, tokenSchema,
} from '@crm/shared';
import { ENV, Env } from '../../config/env';
import { ManualTransaction, NoTenant, Public } from '../../common/decorators';
import { Errors } from '../../common/errors';
import { currentAuth } from '../../common/request-context';
import { ZodPipe } from '../../common/zod.pipe';
import { AuthService, SessionResult } from './auth.service';

export const REFRESH_COOKIE = 'crm_rt';
const AUTH_LIMIT = { default: { limit: Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE ?? 10), ttl: 60_000 } };

@Controller('auth')
@ManualTransaction()
export class AuthController {
  constructor(private readonly auth: AuthService, @Inject(ENV) private readonly env: Env) {}

  @Post('register')
  @Public()
  @Throttle(AUTH_LIMIT)
  async register(@Body(new ZodPipe(registerSchema)) body: z.output<typeof registerSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.register(body, meta(req)));
  }

  @Post('login')
  @Public()
  @HttpCode(200)
  @Throttle(AUTH_LIMIT)
  async login(@Body(new ZodPipe(loginSchema)) body: z.output<typeof loginSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.login(body, meta(req)));
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.checkOrigin(req);
    try {
      return this.respond(res, await this.auth.refresh(req.cookies?.[REFRESH_COOKIE], meta(req)));
    } catch (e) {
      this.clearCookie(res);
      throw e;
    }
  }

  @Post('logout')
  @Public()
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.checkOrigin(req);
    await this.auth.logout(req.cookies?.[REFRESH_COOKIE]);
    this.clearCookie(res);
  }

  @Post('switch-organization')
  @NoTenant()
  @HttpCode(200)
  switchTenant(@Body(new ZodPipe(switchTenantSchema)) body: { tenantId: string }) {
    const a = currentAuth();
    return this.auth.switchTenant(a.userId, a.sessionId, body.tenantId);
  }

  @Post('verify-email')
  @Public()
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  async verifyEmail(@Body(new ZodPipe(tokenSchema)) body: { token: string }) {
    await this.auth.verifyEmail(body.token);
  }

  @Post('resend-verification')
  @NoTenant()
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  async resendVerification() {
    await this.auth.resendVerification(currentAuth().userId);
  }

  @Post('forgot-password')
  @Public()
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  async forgotPassword(@Body(new ZodPipe(forgotPasswordSchema)) body: { email: string }) {
    await this.auth.forgotPassword(body.email);
  }

  @Post('reset-password')
  @Public()
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  async resetPassword(@Body(new ZodPipe(resetPasswordSchema)) body: { token: string; password: string }) {
    await this.auth.resetPassword(body.token, body.password);
  }

  @Post('change-password')
  @NoTenant()
  @HttpCode(204)
  @Throttle(AUTH_LIMIT)
  async changePassword(@Body(new ZodPipe(changePasswordSchema)) body: z.output<typeof changePasswordSchema>) {
    const a = currentAuth();
    await this.auth.changePassword(a.userId, a.sessionId, body.currentPassword, body.newPassword);
  }

  // ---------------------------------------------------------------------------

  /** The refresh token travels only in an HttpOnly cookie scoped to /api/v1/auth; the access token in the body. */
  private respond(res: Response, s: SessionResult) {
    res.cookie(REFRESH_COOKIE, s.refreshToken, {
      httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'strict', path: '/api/v1/auth', expires: s.refreshExpiresAt,
    });
    return { accessToken: s.accessToken, expiresIn: s.expiresIn, tenantId: s.tenantId };
  }

  private clearCookie(res: Response) {
    res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'strict', path: '/api/v1/auth' });
  }

  /** Cookie-authenticated endpoints accept browser requests only from the configured web origins (CSRF defence in depth). */
  private checkOrigin(req: Request) {
    const origin = req.header('origin');
    if (origin && !this.env.corsOrigins.includes(origin)) throw Errors.forbidden('origin_not_allowed');
  }
}

function meta(req: Request) {
  return { ip: req.ip, userAgent: req.header('user-agent') };
}
