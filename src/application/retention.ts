import type { DbPool } from '@barpraza/service-kit';
import type { ResultSetHeader } from 'mysql2';

/** Four calendar years before now. A 29 February goes back to 28 February, so the cutoff is never later than four years. */
export function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  if (now.getUTCMonth() === 1 && now.getUTCDate() === 29) cutoff.setUTCDate(28);
  cutoff.setUTCFullYear(now.getUTCFullYear() - 4);
  return cutoff;
}

/**
 * Deletes the time entries that ended (or, if never closed, started) more than four years before now,
 * as Spanish law asks to keep the working-time record for four years. Returns how many rows it deleted.
 */
export async function purgeExpiredEntries(pool: DbPool, now: Date): Promise<number> {
  const [result] = await pool.query<ResultSetHeader>(
    'DELETE FROM time_entries WHERE COALESCE(clock_out_at, clock_in_at) < ?',
    [retentionCutoff(now)],
  );
  return result.affectedRows;
}
