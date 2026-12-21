// ── config ──
export * from './config/infra.config';

// ── database (persistence, DB-per-service) ──
export * from './database/base.entity';
export * from './database/naming.strategy';
export * from './database/typeorm.factory';

// ── redis (cache / rate limit / token store) ──
export * from './redis/redis.module';

// ── messaging (RabbitMQ event bus) ──
export * from './messaging/event-publisher.service';
export * from './messaging/event-bus.module';
export * from './messaging/rabbitmq-channel';
export * from './messaging/event-checkpoint';
export * from './messaging/rabbitmq-reliability';
export * from './messaging/outbox-relay.service';
export * from './messaging/transactional-outbox';

// ── storage (MinIO) ──
export * from './storage/storage.service';
export * from './storage/storage.module';
