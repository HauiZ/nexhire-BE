import { createEventCheckpoints } from '@nexhire/infra';
import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateEventCheckpoints1796300200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await createEventCheckpoints(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE event_checkpoints');
  }
}
