import { createDomainEventOutbox } from '@nexhire/infra';
import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDomainEventOutbox1796300100000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await createDomainEventOutbox(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE domain_event_outbox');
  }
}
