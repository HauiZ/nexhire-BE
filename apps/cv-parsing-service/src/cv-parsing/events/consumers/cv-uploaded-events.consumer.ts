import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createRabbitMqChannel,
  deadLetterExchangeName,
  retryOrDeadLetter,
  setupReliableQueue,
} from '@nexhire/infra';
import { EVENTS, isEventEnvelope, QUEUES, unwrapEventData, UserRole } from '@nexhire/shared';
import { AmqpConnectionManager, ChannelWrapper, connect } from 'amqp-connection-manager';
import { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { CvParsingService, CvUploadedEventPayload } from '../../cv-parsing.service';
import { TemplateDesignDocumentClient } from '../../../template-design/document-client/document-client.service';
import { ProviderConfigurationException } from '../../../openai/provider-configuration.exception';

@Injectable()
export class CvUploadedEventsConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CvUploadedEventsConsumer.name);
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;
  private exchange?: string;
  private queueName?: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly cvParsingService: CvParsingService,
    private readonly documents: TemplateDesignDocumentClient,
  ) {}

  onModuleInit(): void {
    const url = this.configService.get<string>('rabbitmq.url');
    const exchange = this.configService.get<string>('rabbitmq.exchange');
    const queueName = this.configService.get<string>(
      'cvParsingService.queues.cvUploaded',
      QUEUES.CV_PARSING_CV_UPLOADED,
    );

    if (!url || !exchange) {
      this.logger.warn('RabbitMQ config missing, CV uploaded consumer is disabled');
      return;
    }

    this.exchange = exchange;
    this.queueName = queueName;
    this.connection = connect([url]);
    this.connection.on('connect', () => this.logger.log('RabbitMQ consumer connected'));
    this.connection.on('disconnect', (event) =>
      this.logger.warn(`RabbitMQ consumer disconnected: ${event.err?.message}`),
    );

    this.channel = createRabbitMqChannel(this.connection, this.logger, {
      setup: async (channel: ConfirmChannel) => {
        await setupReliableQueue(channel, {
          exchange,
          queueName,
          bindingKeys: [EVENTS.CV_UPLOADED],
        });
        await channel.prefetch(1);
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
      const decoded: unknown = JSON.parse(message.content.toString());
      const payload = this.parsePayload(decoded);
      const eventId =
        message.properties.messageId ?? (isEventEnvelope(decoded) ? decoded.eventId : undefined);
      const documentUrl = await this.documents.createDownloadUrl(
        { id: payload.candidateUserId, role: UserRole.CANDIDATE },
        payload.documentId,
      );
      await this.cvParsingService.processUploadedCv({ ...payload, documentUrl }, eventId);
      this.channel.ack(message);
    } catch (error) {
      this.logger.error('Failed to process CV uploaded event', error as Error);
      await this.retryOrRequeue(message, error);
    }
  }

  private async retryOrRequeue(message: ConsumeMessage, failure: unknown): Promise<void> {
    try {
      if (failure instanceof ProviderConfigurationException) {
        // Confirm the durable copy before acknowledging; keep original payload and history.
        await this.channel!.publish(
          deadLetterExchangeName(this.exchange!, this.queueName!),
          message.fields.routingKey,
          message.content,
          {
            ...message.properties,
            persistent: true,
            headers: {
              ...message.properties.headers,
              'x-original-queue': this.queueName!,
              'x-dead-letter-reason': 'provider-configuration-error',
              'x-provider-error-code': failure.providerErrorCode,
            },
          },
        );
        this.channel!.ack(message);
        return;
      }
      await retryOrDeadLetter(this.channel!, message, this.exchange!, this.queueName!);
    } catch (error) {
      this.logger.error('Failed to move CV uploaded event to retry/DLQ', error as Error);
      this.channel!.nack(message, false, true);
    }
  }

  private parsePayload(decoded: unknown): CvUploadedEventPayload {
    const payload = unwrapEventData(decoded as CvUploadedEventPayload);
    if (
      !payload.candidateId ||
      !payload.candidateUserId ||
      !payload.candidateCvId ||
      !payload.documentId ||
      !payload.documentUrl
    ) {
      throw new Error('Invalid CV uploaded payload');
    }
    return payload;
  }
}
