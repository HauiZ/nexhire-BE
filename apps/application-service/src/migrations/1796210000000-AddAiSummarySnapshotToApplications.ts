import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAiSummarySnapshotToApplications1796210000000 implements MigrationInterface {
  name = 'AddAiSummarySnapshotToApplications1796210000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "ai_summary_snapshot" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "applications" DROP COLUMN IF EXISTS "ai_summary_snapshot"`,
    );
  }
}
