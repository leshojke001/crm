import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { ENV, Env } from '../../config/env';
import type { AuthInfo } from '../../common/request-context';

const ISSUER = 'crm-api';
const AUDIENCE = 'crm';

/** Short-lived access tokens (HS256). Long-lived sessions are opaque refresh tokens stored hashed in the DB. */
@Injectable()
export class JwtService {
  private readonly key: Uint8Array;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.key = new TextEncoder().encode(env.JWT_SECRET);
  }

  async sign(auth: AuthInfo): Promise<{ token: string; expiresIn: number }> {
    const expiresIn = this.env.ACCESS_TOKEN_TTL_SECONDS;
    const token = await new SignJWT({ tid: auth.tenantId, sid: auth.sessionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(auth.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${expiresIn}s`)
      .sign(this.key);
    return { token, expiresIn };
  }

  async verify(token: string): Promise<AuthInfo | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
      const tid = payload.tid;
      if (tid !== null && typeof tid !== 'string') return null;
      return { userId: payload.sub, tenantId: tid ?? null, sessionId: payload.sid };
    } catch {
      return null;
    }
  }
}
