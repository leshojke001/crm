import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { JwtService } from '../modules/auth/jwt.service';
import { IS_PUBLIC } from './decorators';
import { Errors } from './errors';
import { requestContext } from './request-context';

/** Global guard: every route needs a valid Bearer access token unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.header('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;

    if (token) {
      const auth = await this.jwt.verify(token);
      if (auth) {
        const ctx = requestContext.getStore();
        if (ctx) ctx.auth = auth;
        return true;
      }
      if (!isPublic) throw Errors.unauthorized('token_invalid');
    }
    if (isPublic) return true;
    throw Errors.unauthorized('token_missing');
  }
}
