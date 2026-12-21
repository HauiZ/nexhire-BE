import {
  createRabbitMqChannel,
  acceptSnapshot,
  retryOrRequeue,
  setupReliableQueue,
} from '@nexhire/infra';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { CompanyStatus, EVENTS, QUEUES } from '@nexhire/shared';
import { AmqpConnectionManager, ChannelWrapper, connect } from 'amqp-connection-manager';
import { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { QueryFailedError, Repository } from 'typeorm';
import {
  RECRUITER_COMPANY_LINK_USER_FK,
  RecruiterCompanyLink,
} from '../../entities/recruiter-company-link.entity';

interface CompanyPostingSnapshotChangedPayload {
  companyId: string;
  ownerUserId: string;
  companyName?: string | null;
  companyLogoUrl?: string | null;
  companyLogoDocumentId?: string | null;
  companyStatus: CompanyStatus;
  changedAt?: string;
}

@Injectable()
export class CompanyLinkEventsConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CompanyLinkEventsConsumer.name);
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;
  private retryRoute?: { exchange: string; queueName: string };

  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(RecruiterCompanyLink)
    private readonly linkRepo: Repository<RecruiterCompanyLink>,
  ) {}

  onModuleInit(): void {
    const url = this.configService.get<string>('rabbitmq.url');
    const exchange = this.configService.get<string>('rabbitmq.exchange');
    const queueName = this.configService.get<string>(
      'authService.queues.companyLink',
      QUEUES.AUTH_COMPANY_LINK,
    );

    if (!url || !exchange) {
      this.logger.warn('RabbitMQ config missing, company link consumer is disabled');
      return;
    }

    this.retryRoute = { exchange, queueName: queueName };
    this.connection = connect([url]);
    this.connection.on('connect', () => this.logger.log('RabbitMQ consumer connected'));
    this.connection.on('disconnect', (event) =>
      this.logger.warn(`RabbitMQ consumer disconnected: ${event.err?.message}`),
    );

    this.channel = createRabbitMqChannel(this.connection, this.logger, {
      setup: async (channel: ConfirmChannel) => {
        await setupReliableQueue(channel, {
          exchange,
          queueName: queueName,
          bindingKeys: [EVENTS.COMPANY_POSTING_SNAPSHOT_CHANGED],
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
      await this.upsertCompanyLink(payload);
      this.channel.ack(message);
    } catch (error) {
      if (error instanceof QueryFailedError) {
        const { code, constraint } = error.driverError as { code?: string; constraint?: string };
        if (code === '23503' && constraint === RECRUITER_COMPANY_LINK_USER_FK) {
          this.logger.warn('Ignoring company link event for a user missing from Auth');
          this.channel.ack(message);
          return;
        }
      }
      this.logger.error('Failed to process company link event', error as Error);
      if (this.retryRoute) {
        await retryOrRequeue(this.channel, message, this.retryRoute, this.logger);
      } else {
        this.channel.nack(message, false, true);
      }
    }
  }

  private parsePayload(message: ConsumeMessage): CompanyPostingSnapshotChangedPayload {
    const payload = JSON.parse(message.content.toString()) as CompanyPostingSnapshotChangedPayload;
    if (!payload.companyId || !payload.ownerUserId || !payload.companyStatus) {
      throw new Error('Invalid company posting snapshot payload');
    }
    if (!Object.values(CompanyStatus).includes(payload.companyStatus)) {
      throw new Error(`Invalid company status: ${payload.companyStatus}`);
    }
    return payload;
  }

  private async upsertCompanyLink(payload: CompanyPostingSnapshotChangedPayload): Promise<void> {
    if (!payload.changedAt) {
      await this.saveCompanyLink(payload, this.linkRepo);
      return;
    }
    const changedAt = payload.changedAt;
    await this.linkRepo.manager.transaction(async (manager) => {
      if (
        await acceptSnapshot(
          manager,
          EVENTS.COMPANY_POSTING_SNAPSHOT_CHANGED,
          payload.ownerUserId,
          changedAt,
        )
      ) {
        await this.saveCompanyLink(payload, manager.getRepository(RecruiterCompanyLink));
      }
    });
  }

  private async saveCompanyLink(
    payload: CompanyPostingSnapshotChangedPayload,
    repo: Repository<RecruiterCompanyLink>,
  ): Promise<void> {
    const lastSyncedAt = payload.changedAt ? new Date(payload.changedAt) : new Date();
    const existing = await repo.findOne({ where: { userId: payload.ownerUserId } });
    if (existing) {
      existing.companyId = payload.companyId;
      existing.companyName = payload.companyName ?? null;
      existing.companyLogoUrl = payload.companyLogoUrl ?? null;
      existing.companyLogoDocumentId = payload.companyLogoDocumentId ?? null;
      existing.companyStatus = payload.companyStatus;
      existing.lastSyncedAt = lastSyncedAt;
      await repo.save(existing);
      return;
    }

    await repo.save(
      repo.create({
        userId: payload.ownerUserId,
        companyId: payload.companyId,
        companyName: payload.companyName ?? null,
        companyLogoUrl: payload.companyLogoUrl ?? null,
        companyLogoDocumentId: payload.companyLogoDocumentId ?? null,
        companyStatus: payload.companyStatus,
        lastSyncedAt,
      }),
    );
  }
}
