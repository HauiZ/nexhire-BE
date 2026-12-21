import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AmqpConnectionManager, ChannelWrapper, connect } from 'amqp-connection-manager';
import { ConfirmChannel, Message } from 'amqplib';
import { createRabbitMqChannel } from './rabbitmq-channel';

const PUBLISH_CONFIRM_TIMEOUT_MS = 5000;
const PUBLISH_RETRY_ATTEMPTS = 3;

/**
 * Publishes persistent domain events to the RabbitMQ topic exchange.
 * The Outbox relay retains an event until the broker confirms publication.
 */
@Injectable()
export class EventPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventPublisher.name);
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;
  private confirmChannel?: ConfirmChannel;
  private readonly url: string;
  private readonly exchange: string;

  constructor(config: ConfigService) {
    this.url = config.get<string>('rabbitmq.url') as string;
    this.exchange = config.get<string>('rabbitmq.exchange') as string;
  }

  onModuleInit(): void {
    this.connection = connect([this.url]);
    this.connection.on('connect', () => this.logger.log('RabbitMQ connected'));
    this.connection.on('disconnect', (e) => {
      this.confirmChannel = undefined;
      this.logger.warn(`RabbitMQ disconnected: ${e.err?.message}`);
    });
    this.channel = createRabbitMqChannel(this.connection, this.logger, {
      json: true,
      setup: async (ch: ConfirmChannel) => {
        await ch.assertExchange(this.exchange, 'topic', { durable: true });
        this.confirmChannel = ch;
        ch.once('close', () => {
          if (this.confirmChannel === ch) this.confirmChannel = undefined;
        });
      },
    });
  }

  /** Publish an event. `routingKey` is a dotted topic (e.g. 'application.submitted'). */
  async publish(
    routingKey: string,
    payload: unknown,
    headers?: Record<string, unknown>,
  ): Promise<void> {
    if (!this.channel) {
      throw new Error('EventPublisher channel not initialized');
    }
    await this.publishWithRetry(routingKey, payload, headers);
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
    await this.connection?.close();
  }

  canPublish(): boolean {
    return Boolean(this.confirmChannel);
  }

  async publishOutboxEvent(
    routingKey: string,
    payload: unknown,
    eventId: string,
    { requireSubscriber = true }: { requireSubscriber?: boolean } = {},
  ): Promise<void> {
    const channel = this.confirmChannel;
    if (!channel) throw new Error('RabbitMQ confirm channel is unavailable');
    const attemptId = randomUUID();
    let returned = false;
    const onReturn = (message: Message) => {
      if (message.properties.correlationId === attemptId) returned = true;
    };
    channel.on('return', onReturn);
    try {
      await this.withTimeout(
        new Promise<void>((resolve, reject) => {
          channel.publish(
            this.exchange,
            routingKey,
            Buffer.from(JSON.stringify(payload)),
            {
              persistent: true,
              mandatory: requireSubscriber,
              contentType: 'application/json',
              messageId: eventId,
              correlationId: attemptId,
            },
            (error: unknown) => {
              if (error) reject(error);
              else if (returned)
                reject(new Error(`RabbitMQ returned unroutable event ${routingKey}`));
              else resolve();
            },
          );
        }),
        PUBLISH_CONFIRM_TIMEOUT_MS,
        `RabbitMQ publish confirm timeout routingKey=${routingKey}`,
      );
    } finally {
      channel.removeListener('return', onReturn);
    }
  }

  private async publishWithRetry(
    routingKey: string,
    payload: unknown,
    headers?: Record<string, unknown>,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= PUBLISH_RETRY_ATTEMPTS; attempt += 1) {
      try {
        await this.withTimeout(
          this.channel!.publish(this.exchange, routingKey, payload, {
            persistent: true,
            contentType: 'application/json',
            headers,
          }),
          PUBLISH_CONFIRM_TIMEOUT_MS,
          `RabbitMQ publish confirm timeout routingKey=${routingKey}`,
        );
        return;
      } catch (error) {
        lastError = error;
        this.logger.warn(
          `RabbitMQ publish failed routingKey=${routingKey} attempt=${attempt}/${PUBLISH_RETRY_ATTEMPTS}: ${
            (error as Error).message
          }`,
        );
      }
    }
    throw lastError;
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    message: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
