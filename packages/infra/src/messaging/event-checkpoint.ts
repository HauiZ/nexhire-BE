import { EntityManager, QueryRunner } from 'typeorm';

export async function createEventCheckpoints(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(`
    CREATE TABLE event_checkpoints (
      stream text NOT NULL,
      subject_id text NOT NULL,
      changed_at timestamptz NOT NULL,
      PRIMARY KEY (stream, subject_id)
    )
  `);
}

export async function acceptSnapshot(
  manager: EntityManager,
  stream: string,
  subjectId: string,
  changedAt: string,
): Promise<boolean> {
  const date = new Date(changedAt);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid snapshot timestamp');
  const rows = await manager.query<{ subject_id: string }[]>(
    `INSERT INTO event_checkpoints (stream, subject_id, changed_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (stream, subject_id) DO UPDATE SET changed_at = excluded.changed_at
     WHERE event_checkpoints.changed_at < excluded.changed_at
     RETURNING subject_id`,
    [stream, subjectId, date],
  );
  return rows.length > 0;
}
