import { randomUUID } from 'node:crypto';
import { EntityManager, QueryRunner } from 'typeorm';

export async function enqueueDomainEvent(
  manager: EntityManager,
  routingKey: string,
  payload: unknown,
  options: { dedupeKey?: string; expiresAt?: Date } = {},
): Promise<void> {
  if (!manager.queryRunner?.isTransactionActive) {
    throw new Error('Domain events must be enqueued in the transaction that changes their data');
  }
  await manager.query(
    `INSERT INTO domain_event_outbox (id, routing_key, payload, dedupe_key, expires_at)
     VALUES ($1, $2, $3::jsonb, $4, $5) ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      randomUUID(),
      routingKey,
      JSON.stringify(payload),
      options.dedupeKey ?? null,
      options.expiresAt ?? null,
    ],
  );
}

export async function createDomainEventOutbox(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(`
    CREATE TABLE domain_event_outbox (
      id uuid PRIMARY KEY,
      routing_key text NOT NULL,
      payload jsonb NOT NULL,
      dedupe_key text UNIQUE,
      expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      attempts integer NOT NULL DEFAULT 0,
      claim_id uuid,
      claim_expires_at timestamptz,
      published_at timestamptz,
      discarded_at timestamptz
    )
  `);
  await queryRunner.query(`
    CREATE INDEX idx_domain_event_outbox_pending
    ON domain_event_outbox (next_attempt_at, created_at, id)
    WHERE published_at IS NULL AND discarded_at IS NULL
  `);
}
