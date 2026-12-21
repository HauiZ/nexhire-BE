import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateEmailEventDelivery1796300100000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE email_event_delivery (
        queue_name text NOT NULL,
        event_id text NOT NULL,
        claim_id uuid NOT NULL,
        claim_expires_at timestamptz NOT NULL,
        completed_at timestamptz,
        PRIMARY KEY (queue_name, event_id)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE email_event_delivery');
  }
}
