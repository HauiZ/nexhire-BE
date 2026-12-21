import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EventPublisher } from './event-publisher.service';

interface OutboxDelivery {
  id: string;
  routing_key: string;
  payload: unknown;
  attempts: number;
}

export const OUTBOX_PAYLOAD_PREPARER = Symbol('OUTBOX_PAYLOAD_PREPARER');
export const OUTBOX_OPTIONAL_SUBSCRIBER_KEYS = Symbol('OUTBOX_OPTIONAL_SUBSCRIBER_KEYS');

export interface OutboxPayloadPreparer {
  prepare(routingKey: string, payload: unknown): Promise<unknown>;
}

@Injectable()
export class OutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<void>;
  private nextInspectionAt = 0;
  private backlogAlertActive = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly publisher: EventPublisher,
    @Optional()
    @Inject(OUTBOX_PAYLOAD_PREPARER)
    private readonly payloadPreparer?: OutboxPayloadPreparer,
    @Optional()
    @Inject(OUTBOX_OPTIONAL_SUBSCRIBER_KEYS)
    private readonly optionalSubscriberKeys?: ReadonlySet<string>,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.inFlight ??= this.drain()
        .catch((error: unknown) =>
          this.logger.warn(`Outbox poll failed: ${(error as Error).message}`),
        )
        .finally(() => {
          this.inFlight = undefined;
        });
    }, 1000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.inFlight;
  }

  private async drain(): Promise<void> {
    await this.inspectBacklog();
    if (!this.publisher.canPublish()) return;
    for (let count = 0; count < 20 && this.publisher.canPublish(); count++) {
      const claimId = randomUUID();
      const [event] = await this.dataSource.query<OutboxDelivery[]>(
        `WITH claimable AS (
          SELECT id FROM domain_event_outbox
          WHERE published_at IS NULL AND discarded_at IS NULL AND next_attempt_at <= now()
            AND (expires_at IS NULL OR expires_at > now())
            AND (claim_expires_at IS NULL OR claim_expires_at <= now())
          ORDER BY next_attempt_at, created_at, id
          FOR UPDATE SKIP LOCKED LIMIT 1
        ), claimed AS (
          UPDATE domain_event_outbox AS pending
          SET claim_id = $1, claim_expires_at = now() + interval '90 seconds',
              attempts = pending.attempts + 1
          FROM claimable WHERE pending.id = claimable.id
          RETURNING pending.id, pending.routing_key, pending.payload, pending.attempts
        )
        SELECT * FROM claimed`,
        [claimId],
      );
      if (!event) return;
      try {
        const payload = this.payloadPreparer
          ? await this.payloadPreparer.prepare(event.routing_key, event.payload)
          : event.payload;
        if (payload === undefined) {
          await this.dataSource.query(
            `UPDATE domain_event_outbox
             SET discarded_at = now(), payload = 'null'::jsonb, claim_id = NULL, claim_expires_at = NULL
             WHERE id = $1 AND claim_id = $2`,
            [event.id, claimId],
          );
          continue;
        }
        await this.publisher.publishOutboxEvent(event.routing_key, payload, event.id, {
          requireSubscriber: !this.optionalSubscriberKeys?.has(event.routing_key),
        });
      } catch (error) {
        const retrySeconds = Math.min(60, 2 ** Math.min(event.attempts, 6));
        await this.dataSource.query(
          `UPDATE domain_event_outbox
           SET claim_id = NULL, claim_expires_at = NULL,
               next_attempt_at = now() + $3::int * interval '1 second'
           WHERE id = $1 AND claim_id = $2`,
          [event.id, claimId, retrySeconds],
        );
        this.logger.warn(`Outbox publish failed eventId=${event.id}: ${(error as Error).message}`);
        continue;
      }
      await this.dataSource.query(
        `UPDATE domain_event_outbox
         SET published_at = now(), payload = CASE WHEN expires_at IS NULL THEN payload ELSE 'null'::jsonb END,
             claim_id = NULL, claim_expires_at = NULL
         WHERE id = $1 AND claim_id = $2`,
        [event.id, claimId],
      );
    }
  }

  private async inspectBacklog(): Promise<void> {
    if (Date.now() < this.nextInspectionAt) return;
    this.nextInspectionAt = Date.now() + 30_000;
    await this.dataSource.query(`
      UPDATE domain_event_outbox SET discarded_at = now(), payload = 'null'::jsonb,
        claim_id = NULL, claim_expires_at = NULL
      WHERE published_at IS NULL AND discarded_at IS NULL AND expires_at <= now()
        AND (claim_expires_at IS NULL OR claim_expires_at <= now())
    `);
    const [backlog] = await this.dataSource.query<{ count: number; oldest_seconds: number }[]>(`
      SELECT count(*)::int AS count,
             coalesce(extract(epoch FROM now() - min(created_at)), 0)::int AS oldest_seconds
      FROM domain_event_outbox WHERE published_at IS NULL AND discarded_at IS NULL
    `);
    if (backlog.oldest_seconds >= 60) {
      this.logger.warn(
        `Outbox backlog pending=${backlog.count} oldestSeconds=${backlog.oldest_seconds}`,
      );
      this.backlogAlertActive = true;
    } else if (this.backlogAlertActive) {
      this.logger.log(`Outbox backlog recovered pending=${backlog.count}`);
      this.backlogAlertActive = false;
    }
  }
}
