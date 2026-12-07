import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { z } from 'zod';
import type { TimeEntry } from '../domain/time-entry.js';

const rowSchema = z.object({
  id: z.string(),
  staff_id: z.string(),
  clock_in_at: z.date(),
  clock_out_at: z.date().nullable(),
  device_id: z.string().nullable(),
  method: z.enum(['pin', 'app', 'owner']),
  edited_by: z.string().nullable(),
  edit_reason: z.string().nullable(),
  corrects_id: z.string().nullable(),
  superseded_at: z.date().nullable(),
});

const COLUMNS =
  'id, staff_id, clock_in_at, clock_out_at, device_id, method, edited_by, edit_reason, corrects_id, superseded_at';

type Db = Pick<PoolConnection, 'query'>;

function toEntry(row: RowDataPacket): TimeEntry {
  const r = rowSchema.parse(row);
  return {
    id: r.id,
    staffId: r.staff_id,
    clockInAt: r.clock_in_at,
    clockOutAt: r.clock_out_at,
    deviceId: r.device_id,
    method: r.method,
    editedBy: r.edited_by,
    editReason: r.edit_reason,
    correctsId: r.corrects_id,
    supersededAt: r.superseded_at,
  };
}

/** Inserts one entry. Throws ER_DUP_ENTRY when the person already has an open entry. */
export async function insertEntry(db: Db, entry: TimeEntry, createdAt: Date): Promise<void> {
  await db.query(`INSERT INTO time_entries (${COLUMNS}, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
    entry.id,
    entry.staffId,
    entry.clockInAt,
    entry.clockOutAt,
    entry.deviceId,
    entry.method,
    entry.editedBy,
    entry.editReason,
    entry.correctsId,
    entry.supersededAt,
    createdAt,
  ]);
}

/** The open entry of a person, locked for the transaction. */
export async function findOpenEntry(db: Db, staffId: string): Promise<TimeEntry | undefined> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM time_entries WHERE open_staff_id = ? FOR UPDATE`,
    [staffId],
  );
  return rows[0] ? toEntry(rows[0]) : undefined;
}

/** One entry by id, locked for the transaction. */
export async function findEntry(db: Db, id: string): Promise<TimeEntry | undefined> {
  const [rows] = await db.query<RowDataPacket[]>(`SELECT ${COLUMNS} FROM time_entries WHERE id = ? FOR UPDATE`, [id]);
  return rows[0] ? toEntry(rows[0]) : undefined;
}

export async function closeEntry(db: Db, id: string, clockOutAt: Date): Promise<void> {
  await db.query('UPDATE time_entries SET clock_out_at = ? WHERE id = ?', [clockOutAt, id]);
}

export async function supersedeEntry(db: Db, id: string, at: Date): Promise<void> {
  await db.query('UPDATE time_entries SET superseded_at = ? WHERE id = ?', [at, id]);
}

/** Entries whose clock-in is in [from, to), oldest first, of one person or of everyone. */
export async function listEntries(
  db: Db,
  filter: { from: Date; to: Date; staffId: string | undefined },
): Promise<TimeEntry[]> {
  const byStaff = filter.staffId === undefined ? '' : ' AND staff_id = ?';
  const params: unknown[] = [filter.from, filter.to, ...(filter.staffId === undefined ? [] : [filter.staffId])];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${COLUMNS} FROM time_entries WHERE clock_in_at >= ? AND clock_in_at < ?${byStaff} ORDER BY clock_in_at, created_at, id`,
    params,
  );
  return rows.map(toEntry);
}
