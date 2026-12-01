import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddJobSearchTrigramIndexes1796000000000 implements MigrationInterface {
  name = 'AddJobSearchTrigramIndexes1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pg_trgm"`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_jobs_search_title_trgm"
      ON "jobs" USING GIN ("search_title" gin_trgm_ops)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_jobs_search_skills_trgm"
      ON "jobs" USING GIN ("search_skills" gin_trgm_ops)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_jobs_search_company_name_trgm"
      ON "jobs" USING GIN ("search_company_name" gin_trgm_ops)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_jobs_search_location_trgm"
      ON "jobs" USING GIN ("search_location" gin_trgm_ops)
    `);

    const normalizeTechSql = (col: string) => `
      trim(regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(
                  regexp_replace(
                    regexp_replace(
                      regexp_replace(coalesce(${col}, ''), '(^|[[:space:],;/|()\\[\\]])c\\+\\+(?=$|[[:space:],;/|()\\[\\].!?])', '\\1cpp', 'gi'),
                      '(^|[[:space:],;/|()\\[\\]])c#(?=$|[[:space:],;/|()\\[\\].!?])', '\\1csharp', 'gi'
                    ),
                    '(^|[[:space:],;/|()\\[\\]])f#(?=$|[[:space:],;/|()\\[\\].!?])', '\\1fsharp', 'gi'
                  ),
                  '(^|[[:space:],;/|()\\[\\]])asp\\.net(?=$|[[:space:],;/|()\\[\\].!?])', '\\1aspnet dotnet', 'gi'
                ),
                '(^|[[:space:],;/|()\\[\\]])\\.net(?=$|[[:space:],;/|()\\[\\].!?])', '\\1dotnet', 'gi'
              ),
              '(^|[[:space:],;/|()\\[\\]])(node|next|nuxt|vue|react|nest|express|three)\\.js(?=$|[[:space:],;/|()\\[\\].!?])', '\\1\\2js', 'gi'
            ),
            '(^|[[:space:],;/|()\\[\\]])objective-c(?=$|[[:space:],;/|()\\[\\].!?])', '\\1objectivec', 'gi'
          ),
          '[^a-z0-9\\s-]+', ' ', 'g'
        ),
        '\\s+', ' ', 'g'
      ))
    `;

    await queryRunner.query(`
      UPDATE "jobs"
      SET
        "search_title" = ${normalizeTechSql('"search_title"')},
        "search_skills" = ${normalizeTechSql('"search_skills"')},
        "search_requirements" = ${normalizeTechSql('"search_requirements"')},
        "search_description" = ${normalizeTechSql('"search_description"')},
        "search_text" = ${normalizeTechSql('"search_text"')}
      WHERE
        "search_text" ~* '(c\\+\\+|c#|f#|\\.net|\\.js|objective-c)'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_jobs_search_location_trgm"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_jobs_search_company_name_trgm"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_jobs_search_skills_trgm"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_jobs_search_title_trgm"`);
  }
}
