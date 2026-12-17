import { ForbiddenException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { REDIS_CLIENT } from '@nexhire/infra';
import { AuthUser, ERROR_CODES, JwtPayload } from '@nexhire/shared';
import { Redis } from 'ioredis';
import { firstValueFrom, from, timeout } from 'rxjs';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService, @Inject(REDIS_CLIENT) private readonly redis: Redis) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('gateway.jwt.accessSecret') as string,
    });
  }

  /** Return value becomes request.user. */
  async validate(payload: JwtPayload): Promise<AuthUser> {
    let version: number;
    let restriction: { status?: string; reason?: string } | null;
    try {
      if (this.redis.status !== 'ready') throw new Error('Session store disconnected');
      const [storedVersion, storedRestriction] = await firstValueFrom(
        from(this.redis.mget(
          `auth:token-version:${payload.sub}`,
          `auth:account-restriction:${payload.sub}`,
        )).pipe(timeout(1_500)),
      );
      version = Number(storedVersion ?? 0);
      restriction = storedRestriction ? JSON.parse(storedRestriction) : null;
      if (!Number.isSafeInteger(version) || version < 0 ||
          (storedRestriction && !['SUSPENDED', 'BANNED', 'ARCHIVED'].includes(restriction?.status ?? ''))) {
        throw new Error('Invalid session state');
      }
    } catch {
      throw new ServiceUnavailableException('Account session verification unavailable');
    }
    if (restriction) {
      const code =
        restriction.status === 'BANNED' ? ERROR_CODES.AUTH.ACCOUNT_BANNED :
        restriction.status === 'ARCHIVED' ? ERROR_CODES.AUTH.ACCOUNT_ARCHIVED :
        ERROR_CODES.AUTH.ACCOUNT_NOT_ACTIVE;
      throw new ForbiddenException({
        code,
        message: typeof restriction.reason === 'string' && restriction.reason
          ? restriction.reason : 'Account is not active',
      });
    }
    if ((payload.tokenVersion ?? 0) !== version) {
      throw new ForbiddenException({ code: 'AUTH.SESSION_REVOKED', message: 'Session has been revoked' });
    }
    return { id: payload.sub, role: payload.role, companyId: payload.companyId };
  }
}
