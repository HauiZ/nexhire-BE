import { MigrationInterface, QueryRunner } from 'typeorm';

export class AllowEvidenceSummaryUsageWithoutParseRequest1796500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "ai_usage_logs" ALTER COLUMN "parse_request_id" DROP NOT NULL',
    );
    await queryRunner.query(
      "ALTER TABLE \"ai_usage_logs\" ADD CONSTRAINT \"ck_ai_usage_logs_parse_request_required\" CHECK (\"parse_request_id\" IS NOT NULL OR \"operation\" = 'EVIDENCE_SUMMARY')",
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Refuse rollback on databases with summary logs instead of deleting usage history.
    await queryRunner.query(
      'ALTER TABLE "ai_usage_logs" ALTER COLUMN "parse_request_id" SET NOT NULL',
    );
    await queryRunner.query(
      'ALTER TABLE "ai_usage_logs" DROP CONSTRAINT "ck_ai_usage_logs_parse_request_required"',
    );
  }
}
