import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  buildTypeOrmOptions,
  databaseConfigFor,
  EventBusModule,
  OUTBOX_PAYLOAD_PREPARER,
  OutboxRelay,
  rabbitmqConfig,
  redisConfig,
  RedisModule,
} from '@nexhire/infra';
import { InternalAuthGuard, RolesGuard } from '@nexhire/shared';
import { AdminUserModule } from './admin-user/admin-user.module';
import { AuthModule } from './auth/auth.module';
import { AuthEmailOutbox } from './auth/events/auth-email-outbox.service';
import { PermissionModule } from './permission/permission.module';
import { authServiceConfig } from './config/auth-service.config';
import { validationSchema } from './config/env.validation';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfigFor('AUTH_SERVICE'), redisConfig, rabbitmqConfig, authServiceConfig],
      validationSchema,
    }),
    TypeOrmModule.forRootAsync({ inject: [ConfigService], useFactory: buildTypeOrmOptions() }),
    RedisModule.forRoot(),
    EventBusModule,
    HealthModule,
    AuthModule,
    AdminUserModule,
    PermissionModule,
  ],
  providers: [
    OutboxRelay,
    { provide: OUTBOX_PAYLOAD_PREPARER, useExisting: AuthEmailOutbox },
    { provide: APP_GUARD, useClass: InternalAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AuthServiceModule {}
