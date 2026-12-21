import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRabbitMqChannel, retryOrRequeue, setupReliableQueue } from '@nexhire/infra';
import { EVENTS, isEventEnvelope, QUEUES, unwrapEventData } from '@nexhire/shared';
import { AmqpConnectionManager, ChannelWrapper, connect } from 'amqp-connection-manager';
import { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { DataSource } from 'typeorm';
import { EmailService } from './email.service';

type VerifyEmailEventPayload = {
  email: string;
  fullName: string | null;
  token: string;
  expiresAt: string;
};

type UserLifecycleEventPayload = {
  userId: string;
  email: string;
  fullName?: string | null;
  previousStatus: string;
  status: string;
  reason?: string | null;
  changedAt?: string;
};

@Injectable()
export class EmailEventsConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailEventsConsumer.name);
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  constructor(
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    const url = this.configService.get<string>('rabbitmq.url');
    const exchange = this.configService.get<string>('rabbitmq.exchange');
    const queueName = this.configService.get<string>(
      'notificationService.queues.emailVerification',
      'notification.email.verification',
    );
    const passwordResetQueueName = this.configService.get<string>(
      'notificationService.queues.passwordReset',
      'notification.email.password-reset',
    );
    const userLifecycleQueueName = this.configService.get<string>(
      'notificationService.queues.userLifecycle',
      QUEUES.NOTIFICATION_EMAIL_USER_LIFECYCLE,
    );

    if (!url || !exchange) {
      this.logger.warn('RabbitMQ config missing, email event consumer is disabled');
      return;
    }

    this.connection = connect([url]);
    this.connection.on('connect', () => this.logger.log('RabbitMQ consumer connected'));
    this.connection.on('disconnect', (event) =>
      this.logger.warn(`RabbitMQ consumer disconnected: ${event.err?.message}`),
    );

    this.channel = createRabbitMqChannel(this.connection, this.logger, {
      setup: async (channel: ConfirmChannel) => {
        await channel.prefetch(4);
        const subscriptions = [
          { queueName, bindingKeys: [EVENTS.AUTH_EMAIL_VERIFICATION_REQUESTED] },
          {
            queueName: passwordResetQueueName,
            bindingKeys: [EVENTS.AUTH_PASSWORD_RESET_REQUESTED],
          },
          { queueName: userLifecycleQueueName, bindingKeys: [EVENTS.USER_LIFECYCLE_CHANGED] },
        ];
        for (const subscription of subscriptions) {
          const route = { exchange, ...subscription };
          await setupReliableQueue(channel, route);
          await channel.consume(route.queueName, (message) => this.consume(message, route), {
            noAck: false,
          });
        }
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
    await this.connection?.close();
  }

  private async consume(
    message: ConsumeMessage | null,
    route: { exchange: string; queueName: string },
  ): Promise<void> {
    if (!message || !this.channel) return;
    try {
      const decoded: unknown = JSON.parse(message.content.toString());
      const eventId =
        message.properties.messageId ?? (isEventEnvelope(decoded) ? decoded.eventId : undefined);
      const payload = unwrapEventData(decoded);
      const send = () => this.deliver(message.fields.routingKey, payload);
      if (eventId) {
        await this.deliverOnce(route.queueName, eventId, send);
      } else {
        // Existing messages from before the migration did not always identify the event.
        await send();
      }
      this.channel.ack(message);
    } catch {
      // Transport errors may contain recipients or message details.
      this.logger.error(`Email event delivery failed queue=${route.queueName}`);
      await retryOrRequeue(this.channel, message, route, this.logger);
    }
  }

  private async deliver(routingKey: string, raw: unknown): Promise<void> {
    if (routingKey === EVENTS.USER_LIFECYCLE_CHANGED) {
      await this.emailService.sendUserLifecycleEmail(raw as UserLifecycleEventPayload);
      return;
    }
    const payload = raw as VerifyEmailEventPayload;
    const expiresAt = Date.parse(payload.expiresAt);
    if (!Number.isFinite(expiresAt)) throw new Error('Invalid email event expiry');
    if (expiresAt <= Date.now()) return;
    if (routingKey === EVENTS.AUTH_EMAIL_VERIFICATION_REQUESTED) {
      await this.emailService.sendVerifyEmail(payload);
    } else if (routingKey === EVENTS.AUTH_PASSWORD_RESET_REQUESTED) {
      await this.emailService.sendPasswordResetEmail(payload);
    } else {
      throw new Error('Unknown email event routing key');
    }
  }

  private async deliverOnce(
    queue: string,
    eventId: string,
    send: () => Promise<void>,
  ): Promise<void> {
    const lease = randomUUID();
    const claimed = await this.dataSource.query<{ claim_id: string }[]>(
      `INSERT INTO email_event_delivery (queue_name, event_id, claim_id, claim_expires_at)
       VALUES ($1, $2, $3, now() + interval '2 minutes')
       ON CONFLICT (queue_name, event_id) DO UPDATE
       SET claim_id = excluded.claim_id, claim_expires_at = excluded.claim_expires_at
       WHERE email_event_delivery.completed_at IS NULL
         AND email_event_delivery.claim_expires_at <= now()
       RETURNING claim_id`,
      [queue, eventId, lease],
    );
    if (!claimed.length) {
      const [known] = await this.dataSource.query<{ completed_at: Date | null }[]>(
        'SELECT completed_at FROM email_event_delivery WHERE queue_name = $1 AND event_id = $2',
        [queue, eventId],
      );
      if (known?.completed_at) return;
      throw new Error('Email event is already being processed');
    }
    try {
      await send();
    } catch (error) {
      await this.dataSource.query(
        `UPDATE email_event_delivery SET claim_expires_at = now()
         WHERE queue_name = $1 AND event_id = $2 AND claim_id = $3`,
        [queue, eventId, lease],
      );
      throw error;
    }
    await this.dataSource.query(
      `UPDATE email_event_delivery SET completed_at = now()
       WHERE queue_name = $1 AND event_id = $2 AND claim_id = $3`,
      [queue, eventId, lease],
    );
  }
}
