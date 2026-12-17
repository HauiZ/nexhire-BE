import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { RedisModule, redisConfig } from '@nexhire/infra';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { gatewayConfig } from './config/gateway.config';
import { validationSchema } from './config/env.validation';
import { JwtStrategy } from './strategies/jwt.strategy';
import { OptionalJwtAuthGuard } from './guards/optional-jwt.guard';
import { ProxyModule } from './proxy/proxy.module';
import { HealthModule } from './health/health.module';
import { buildGatewayThrottlers } from './rate-limit/auth-rate-limit';
import { RecruiterDashboardModule } from './recruiter-dashboard/recruiter-dashboard.module';
import { AdminDashboardModule } from './admin-dashboard/admin-dashboard.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [gatewayConfig, redisConfig],
      validationSchema,
    }),
    ThrottlerModule.forRoot(buildGatewayThrottlers()),
    PassportModule,
    RedisModule.forRoot(),
    AdminDashboardModule,
    RecruiterDashboardModule,
    ProxyModule,
    HealthModule,
  ],
  providers: [
    JwtStrategy,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Keep anonymous routes available and reject revoked authenticated sessions.
    { provide: APP_GUARD, useClass: OptionalJwtAuthGuard },
  ],
})
export class GatewayModule {}
