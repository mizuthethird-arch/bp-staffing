import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import type { Shift } from '../domain/rota.js';

type Db = Pick<PoolConnection, 'query'>;

const toShift = (row: RowDataPacket): Shift => ({
  id: row['id'] as string,
  staffId: row['staff_id'] as string | null,
  role: row['role'] as string,
  startsAt: row['starts_at'] as Date,
  endsAt: row['ends_at'] as Date,
});

export async function findPublishedAt(db: Db, week: string): Promise<Date | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT published_at FROM rota_weeks WHERE week = ?', [week]);
  return (rows[0]?.['published_at'] as Date | undefined) ?? null;
}

/** Marks the week as published and holds its row, so two people publish it one after the other. */
export async function publishWeek(db: Db, week: string, at: Date): Promise<void> {
  await db.query(
    'INSERT INTO rota_weeks (week, published_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE published_at = VALUES(published_at)',
    [week, at],
  );
}

export async function listWeekShifts(db: Db, week: string): Promise<Shift[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM planned_shifts WHERE week = ? ORDER BY starts_at, ends_at, id',
    [week],
  );
  return rows.map(toShift);
}

export async function replaceShifts(db: Db, week: string, shifts: readonly Shift[]): Promise<void> {
  await db.query('DELETE FROM planned_shifts WHERE week = ?', [week]);
  if (shifts.length === 0) return;
  await db.query('INSERT INTO planned_shifts (id, week, staff_id, role, starts_at, ends_at) VALUES ?', [
    shifts.map((shift) => [shift.id, week, shift.staffId, shift.role, shift.startsAt, shift.endsAt]),
  ]);
}

/** The shifts of the weeks before and after that touch the time between two instants. */
export async function listNeighbourShifts(db: Db, week: string, from: Date, to: Date): Promise<Shift[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM planned_shifts WHERE week <> ? AND staff_id IS NOT NULL AND ends_at > ? AND starts_at < ?',
    [week, from, to],
  );
  return rows.map(toShift);
}

/** The shifts of a person that end after an instant, by start. */
export async function listShiftsOf(db: Db, staffId: string, endAfter: Date): Promise<Shift[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT * FROM planned_shifts WHERE staff_id = ? AND ends_at > ? ORDER BY starts_at LIMIT 200',
    [staffId, endAfter],
  );
  return rows.map(toShift);
}

export async function saveCalendar(db: Db, staffId: string, tokenHash: Buffer, at: Date): Promise<void> {
  await db.query(
    `INSERT INTO rota_calendars (staff_id, token_hash, created_at) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE token_hash = VALUES(token_hash), created_at = VALUES(created_at)`,
    [staffId, tokenHash, at],
  );
}

export async function hasCalendar(db: Db, staffId: string): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT 1 FROM rota_calendars WHERE staff_id = ?', [staffId]);
  return rows.length > 0;
}

export async function findCalendarOwner(db: Db, tokenHash: Buffer): Promise<string | null> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT staff_id FROM rota_calendars WHERE token_hash = ?', [
    tokenHash,
  ]);
  return (rows[0]?.['staff_id'] as string | undefined) ?? null;
}
