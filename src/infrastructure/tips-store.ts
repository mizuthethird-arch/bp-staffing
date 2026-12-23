import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { daysBetween } from '../domain/madrid-time.js';
import type { TipRule, TipShare, WorkedTime } from '../domain/tips.js';

type Db = Pick<PoolConnection, 'query'>;

export interface TipPool {
  id: string;
  periodStart: string;
  periodEnd: string;
  totalCents: number;
  rule: TipRule;
  closedAt: Date | null;
  closedBy: string | null;
}

export interface OwnTip {
  periodStart: string;
  periodEnd: string;
  minutes: number;
  amountCents: number;
}

const DAY = '%Y-%m-%d';
const POOL_COLUMNS = `id, DATE_FORMAT(period_start, '${DAY}') AS first_day, DATE_FORMAT(period_end, '${DAY}') AS last_day,
  total_cents, rule, closed_at, closed_by`;

const toPool = (row: RowDataPacket): TipPool => ({
  id: row['id'] as string,
  periodStart: row['first_day'] as string,
  periodEnd: row['last_day'] as string,
  totalCents: row['total_cents'] as number,
  rule: row['rule'] as TipRule,
  closedAt: row['closed_at'] as Date | null,
  closedBy: row['closed_by'] as string | null,
});

/** Throws ER_DUP_ENTRY when another pool covers one of the days. */
export async function insertPool(db: Db, pool: TipPool, at: Date): Promise<void> {
  await db.query(
    'INSERT INTO tip_pools (id, period_start, period_end, total_cents, rule, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [pool.id, pool.periodStart, pool.periodEnd, pool.totalCents, pool.rule, at],
  );
  await db.query('INSERT INTO tip_pool_days (day, pool_id) VALUES ?', [
    daysBetween(pool.periodStart, pool.periodEnd).map((day) => [day, pool.id]),
  ]);
}

export async function listPools(db: Db): Promise<TipPool[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${POOL_COLUMNS} FROM tip_pools ORDER BY period_start DESC LIMIT 50`,
  );
  return rows.map(toPool);
}

/** One pool, locked for the transaction. */
export async function lockPool(db: Db, id: string): Promise<TipPool | undefined> {
  const [rows] = await db.query<RowDataPacket[]>(`SELECT ${POOL_COLUMNS} FROM tip_pools WHERE id = ? FOR UPDATE`, [id]);
  return rows[0] && toPool(rows[0]);
}

export async function updatePool(db: Db, id: string, totalCents: number, rule: TipRule): Promise<void> {
  await db.query('UPDATE tip_pools SET total_cents = ?, rule = ? WHERE id = ?', [totalCents, rule, id]);
}

export async function closePool(db: Db, id: string, at: Date, by: string, shares: readonly TipShare[]): Promise<void> {
  await db.query('UPDATE tip_pools SET closed_at = ?, closed_by = ? WHERE id = ?', [at, by, id]);
  await db.query('INSERT INTO tip_allocations (pool_id, staff_id, minutes, amount_cents) VALUES ?', [
    shares.map((share) => [id, share.staffId, share.minutes, share.amountCents]),
  ]);
}

export async function listAllocations(db: Db, poolId: string): Promise<TipShare[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT staff_id, minutes, amount_cents FROM tip_allocations WHERE pool_id = ? ORDER BY staff_id',
    [poolId],
  );
  return rows.map((row) => ({
    staffId: row['staff_id'] as string,
    minutes: row['minutes'] as number,
    amountCents: row['amount_cents'] as number,
  }));
}

/** Minutes each person clocked in the entries that start in [from, to). A corrected entry counts once, with its last times. */
export async function sumWorkedMinutes(db: Db, from: Date, to: Date): Promise<WorkedTime[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT staff_id, FLOOR(SUM(TIMESTAMPDIFF(SECOND, clock_in_at, clock_out_at)) / 60) AS minutes FROM time_entries
     WHERE clock_in_at >= ? AND clock_in_at < ? AND clock_out_at IS NOT NULL AND superseded_at IS NULL
     GROUP BY staff_id ORDER BY staff_id`,
    [from, to],
  );
  return rows.map((row) => ({ staffId: row['staff_id'] as string, minutes: Number(row['minutes']) }));
}

export async function hasOpenEntries(db: Db, from: Date, to: Date): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT 1 FROM time_entries
     WHERE clock_in_at >= ? AND clock_in_at < ? AND clock_out_at IS NULL AND superseded_at IS NULL LIMIT 1`,
    [from, to],
  );
  return rows.length > 0;
}

/** What a person got from the closed pools, newest first. */
export async function listTipsOf(db: Db, staffId: string): Promise<OwnTip[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(p.period_start, '${DAY}') AS first_day, DATE_FORMAT(p.period_end, '${DAY}') AS last_day,
            a.minutes, a.amount_cents
       FROM tip_allocations a JOIN tip_pools p ON p.id = a.pool_id
      WHERE a.staff_id = ? ORDER BY p.period_start DESC LIMIT 20`,
    [staffId],
  );
  return rows.map((row) => ({
    periodStart: row['first_day'] as string,
    periodEnd: row['last_day'] as string,
    minutes: row['minutes'] as number,
    amountCents: row['amount_cents'] as number,
  }));
}
