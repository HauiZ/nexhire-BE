import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRabbitMqChannel, retryOrDeadLetter, setupReliableQueue } from '@nexhire/infra';
import { EVENTS, QUEUES, unwrapEventData, isUnavailableMatchScore } from '@nexhire/shared';
import { AmqpConnectionManager, ChannelWrapper, connect } from 'amqp-connection-manager';
import { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { isUUID } from 'class-validator';
import { ApplicationService } from '../../application.service';
import { ApplicationMatchLevel } from '../../entities/application.entity';

interface MatchingCompletedPayload {
  applicationId?: string | null;
  scoringStatus?: 'NOT_AVAILABLE';
  totalScore: number | null;
  matchLevel?: ApplicationMatchLevel | null;
  status?: 'SUCCEEDED' | 'FAILED';
  errorMessage?: string | null;
}

@Injectable()
export class MatchingCompletedEventsConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MatchingCompletedEventsConsumer.name);
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;
  private exchange?: string;
  private queueName?: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly applicationService: ApplicationService,
  ) {}

  onModuleInit(): void {
    const url = this.configService.get<string>('rabbitmq.url');
    const exchange = this.configService.get<string>('rabbitmq.exchange');
    const queueName = this.configService.get<string>(
      'applicationService.queues.matchingCompleted',
      QUEUES.APPLICATION_MATCHING_COMPLETED,
    );

    if (!url || !exchange) {
      this.logger.warn('RabbitMQ config missing, matching completed consumer is disabled');
      return;
    }

    this.exchange = exchange;
    this.queueName = queueName;
    this.connection = connect([url]);
    this.connection.on('connect', () => this.logger.log('RabbitMQ matching consumer connected'));
    this.connection.on('disconnect', (event) =>
      this.logger.warn(`RabbitMQ matching consumer disconnected: ${event.err?.message}`),
    );

    this.channel = createRabbitMqChannel(this.connection, this.logger, {
      setup: async (channel: ConfirmChannel) => {
        await setupReliableQueue(channel, {
          exchange,
          queueName,
          bindingKeys: [EVENTS.MATCHING_COMPLETED],
        });
        await channel.consume(queueName, (message) => this.consume(message), { noAck: false });
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
    await this.connection?.close();
  }

  private async consume(message: ConsumeMessage | null): Promise<void> {
    if (!message || !this.channel) {
      return;
    }

    try {
      const payload = this.parsePayload(message);
      if (!isUnavailableMatchScore(payload)) {
        this.logger.warn(
          'Ignoring deprecated numeric matching.completed; aggregate scoring is retired',
        );
        this.channel.ack(message);
        return;
      }
      if (!payload.applicationId) {
        this.logger.warn('Ignoring matching.completed without applicationId');
        this.channel.ack(message);
        return;
      }
      if (payload.status === 'FAILED') {
        this.logger.warn(
          `Matching failed applicationId=${payload.applicationId}: ${payload.errorMessage ?? 'unknown error'}`,
        );
        this.channel.ack(message);
        return;
      }
      await this.applicationService.updateMatchSnapshot(payload.applicationId, {
        scoringStatus: payload.scoringStatus,
        matchScore: payload.totalScore,
        matchLevel: payload.matchLevel,
      });
      this.channel.ack(message);
      if (typeof this.applicationService.precomputeEvidenceSummary === 'function') {
        void this.applicationService.precomputeEvidenceSummary(payload.applicationId);
      }
    } catch (error) {
      this.logger.error('Failed to process matching completed event', error as Error);
      await this.retryOrRequeue(message);
    }
  }

  private async retryOrRequeue(message: ConsumeMessage): Promise<void> {
    try {
      await retryOrDeadLetter(this.channel!, message, this.exchange!, this.queueName!);
    } catch (error) {
      this.logger.error('Failed to move matching completed event to retry/DLQ', error as Error);
      this.channel!.nack(message, false, true);
    }
  }

  private parsePayload(message: ConsumeMessage): MatchingCompletedPayload {
    const payload = unwrapEventData(
      JSON.parse(message.content.toString()) as MatchingCompletedPayload,
    );
    const legacy =
      payload.scoringStatus === undefined &&
      typeof payload.totalScore === 'number' &&
      Number.isFinite(payload.totalScore) &&
      payload.totalScore >= 0 &&
      payload.totalScore <= 100 &&
      (payload.matchLevel === undefined ||
        Object.values(ApplicationMatchLevel).includes(payload.matchLevel!));
    if (
      (!isUnavailableMatchScore(payload) && !legacy) ||
      !['SUCCEEDED', 'FAILED'].includes(payload.status ?? '') ||
      (payload.applicationId !== null &&
        payload.applicationId !== undefined &&
        (typeof payload.applicationId !== 'string' || !isUUID(payload.applicationId)))
    ) {
      throw new Error('Invalid matching.completed payload');
    }
    return payload;
  }
}
