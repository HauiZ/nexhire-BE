import { Controller, Get, Req, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { REDIS_CLIENT } from '@nexhire/infra';
import { AuthUser, UserRole } from '@nexhire/shared';
import request from 'supertest';
import { JwtStrategy } from '../strategies/jwt.strategy';
import { OptionalJwtAuthGuard } from './optional-jwt.guard';

@Controller()
class SessionProbe {
  @Get('private')
  privateRoute(@Req() req: { user?: AuthUser }) {
    if (!req.user) throw new UnauthorizedException();
    return req.user;
  }

  @Get('public')
  publicRoute() {
    return { ok: true };
  }
}

describe('Gateway account session revocation', () => {
  const secret = 'gateway-test-secret-with-at-least-32-characters';
  const signer = new JwtService({ secret });
  const redis = { status: 'ready', mget: jest.fn() };

  it.each([
    [UserRole.RECRUITER, 'SUSPENDED', 'AUTH.ACCOUNT_NOT_ACTIVE'],
    [UserRole.CANDIDATE, 'BANNED', 'AUTH.ACCOUNT_BANNED'],
  ])('rejects the next authenticated request for %s after %s', async (role, status, code) => {
    redis.status = 'ready';
    redis.mget.mockResolvedValue([null, null]);
    const module = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [SessionProbe],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: APP_GUARD, useClass: OptionalJwtAuthGuard },
      ],
    }).compile();
    const app = module.createNestApplication();
    try {
      await app.init();
      const api = request(app.getHttpServer());
      const access = `Bearer ${signer.sign({ sub: 'demo-user', role, tokenVersion: 0 }, { expiresIn: 900 })}`;
      const legacy = `Bearer ${signer.sign({ sub: 'demo-user', role }, { expiresIn: 900 })}`;
      await api.get('/private').set('Authorization', access).expect(200);
      await api.get('/private').set('Authorization', legacy).expect(200);

      redis.mget.mockResolvedValue(['1', JSON.stringify({ status, reason: 'Manual review' })]);
      const result = await api.get('/private').set('Authorization', access).expect(403);
      expect(result.body).toMatchObject({ code, message: 'Manual review' });
      await api.get('/private').set('Authorization', legacy).expect(403);
      await api.get('/public').expect(200, { ok: true });

      redis.mget.mockResolvedValue(['2', null]);
      const revoked = await api.get('/private').set('Authorization', access).expect(403);
      expect(revoked.body.code).toBe('AUTH.SESSION_REVOKED');
      const restored = `Bearer ${signer.sign({ sub: 'demo-user', role, tokenVersion: 2 }, { expiresIn: 900 })}`;
      await api.get('/private').set('Authorization', restored).expect(200);

      redis.status = 'reconnecting';
      await api.get('/private').set('Authorization', restored).expect(503);
      await api.get('/public').expect(200, { ok: true });
    } finally {
      await app.close();
    }
  });
});
