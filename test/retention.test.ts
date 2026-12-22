import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeExpiredEntries, retentionCutoff } from '../src/application/retention.js';

let mysql: MysqlHandle;
let db: TestDatabase;

const now = new Date('2030-06-15T10:00:00.000Z');

async function insert(id: string, clockIn: string, clockOut: string | null): Promise<void> {
  await db.pool.query(
    'INSERT INTO time_entries (id, staff_id, clock_in_at, clock_out_at, method, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, 'ana', new Date(clockIn), clockOut === null ? null : new Date(clockOut), 'pin', new Date(clockIn)],
  );
}

async function ids(): Promise<string[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT id FROM time_entries ORDER BY id');
  return rows.map((row) => String(row['id']));
}

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

describe('retentionCutoff', () => {
  it('is exactly four years before now', () => {
    expect(retentionCutoff(now)).toEqual(new Date('2026-06-15T10:00:00.000Z'));
  });

  it('moves 29 February to 28 February, never later', () => {
    expect(retentionCutoff(new Date('2028-02-29T12:00:00.000Z'))).toEqual(new Date('2024-02-28T12:00:00.000Z'));
  });
});

describe('purgeExpiredEntries', () => {
  it('deletes only entries that ended more than four years ago and keeps everything younger', async () => {
    await insert('a-old', '2026-06-14T08:00:00.000Z', '2026-06-14T16:00:00.000Z');
    await insert('b-just-before', '2026-06-15T02:00:00.000Z', '2026-06-15T09:59:00.000Z');
    await insert('c-ends-after-cutoff', '2026-06-15T02:00:00.000Z', '2026-06-15T10:01:00.000Z');
    await insert('d-at-cutoff', '2026-06-15T03:00:00.000Z', '2026-06-15T10:00:00.000Z');
    await insert('e-recent', '2030-06-14T08:00:00.000Z', '2030-06-14T16:00:00.000Z');
    await insert('f-open-old', '2026-01-10T08:00:00.000Z', null);

    expect(await purgeExpiredEntries(db.pool, now)).toBe(3);
    expect(await ids()).toEqual(['c-ends-after-cutoff', 'd-at-cutoff', 'e-recent']);
  });

  it('deletes nothing on a second run', async () => {
    expect(await purgeExpiredEntries(db.pool, now)).toBe(0);
  });
});
