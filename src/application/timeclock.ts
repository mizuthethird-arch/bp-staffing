import { randomUUID } from 'node:crypto';
import { createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import { checkCorrection, type Correction, type PunchMethod, type TimeEntry } from '../domain/time-entry.js';
import {
  closeEntry,
  findEntry,
  findOpenEntry,
  insertEntry,
  listEntries,
  supersedeEntry,
} from '../infrastructure/time-entries-store.js';

export type Result =
  | { ok: true; entry: TimeEntry }
  | {
      ok: false;
      code: 'already_clocked_in' | 'not_clocked_in' | 'not_found' | 'entry_superseded' | 'validation_error';
      message: string;
    };

export interface Punch {
  staffId: string;
  deviceId: string | null;
  method: PunchMethod;
}

export interface TimeclockDeps {
  pool: DbPool;
  outbox: Outbox;
  now: () => Date;
}

const isDuplicate = (error: unknown) => (error as { code?: unknown }).code === 'ER_DUP_ENTRY';

/** Clock-in, clock-out, corrections and listing of the working-time record. Each change writes its event in the same transaction. */
export function createTimeclock({ pool, outbox, now }: TimeclockDeps) {
  const audit = createAudit(outbox);
  return {
    /** Opens an entry for the person. Refuses a second open entry. */
    async clockIn(punch: Punch): Promise<Result> {
      const at = now();
      const entry: TimeEntry = {
        id: randomUUID(),
        staffId: punch.staffId,
        clockInAt: at,
        clockOutAt: null,
        deviceId: punch.deviceId,
        method: punch.method,
        editedBy: null,
        editReason: null,
        correctsId: null,
        supersededAt: null,
      };
      try {
        await withTransaction(pool, async (tx) => {
          await insertEntry(tx, entry, at);
          await outbox.enqueue(tx, 'timeclock.punched', { staff_id: punch.staffId, kind: 'in', at: at.toISOString() });
        });
      } catch (error) {
        if (isDuplicate(error)) return { ok: false, code: 'already_clocked_in', message: 'Already clocked in' };
        throw error;
      }
      return { ok: true, entry };
    },

    /** Closes the open entry of the person. */
    clockOut(staffId: string): Promise<Result> {
      const at = now();
      return withTransaction(pool, async (tx): Promise<Result> => {
        const open = await findOpenEntry(tx, staffId);
        if (!open) return { ok: false, code: 'not_clocked_in', message: 'Not clocked in' };
        await closeEntry(tx, open.id, at);
        await outbox.enqueue(tx, 'timeclock.punched', { staff_id: staffId, kind: 'out', at: at.toISOString() });
        return { ok: true, entry: { ...open, clockOutAt: at } };
      });
    },

    /** Writes a corrected copy of an entry and marks the original superseded; the original times are never changed. */
    correct(id: string, correction: Correction, editor: { staffId: string; requestId: string }): Promise<Result> {
      const at = now();
      return withTransaction(pool, async (tx): Promise<Result> => {
        const original = await findEntry(tx, id);
        if (!original) return { ok: false, code: 'not_found', message: 'Entry not found' };
        if (original.supersededAt) return { ok: false, code: 'entry_superseded', message: 'Entry already corrected' };
        const check = checkCorrection(original, correction, at);
        if (!check.ok) return { ok: false, code: 'validation_error', message: check.message };
        const entry: TimeEntry = {
          ...original,
          id: randomUUID(),
          clockInAt: check.clockInAt,
          clockOutAt: check.clockOutAt,
          method: 'owner',
          editedBy: editor.staffId,
          editReason: correction.reason,
          correctsId: original.id,
          supersededAt: null,
        };
        await supersedeEntry(tx, original.id, at);
        await insertEntry(tx, entry, at);
        await audit(tx, {
          actor_kind: 'staff',
          actor_id: editor.staffId,
          action: 'timeclock.corrected',
          entity: 'time_entry',
          entity_id: entry.id,
          data: {
            corrects_id: original.id,
            staff_id: original.staffId,
            reason: correction.reason,
            before_clock_in_at: original.clockInAt.toISOString(),
            before_clock_out_at: original.clockOutAt?.toISOString() ?? '',
            clock_in_at: entry.clockInAt.toISOString(),
            clock_out_at: entry.clockOutAt?.toISOString() ?? '',
          },
          request_id: editor.requestId,
        });
        return { ok: true, entry };
      });
    },

    /** Entries whose clock-in is in [from, to), of one person or of everyone. */
    list(filter: { from: Date; to: Date; staffId: string | undefined }): Promise<TimeEntry[]> {
      return listEntries(pool, filter);
    },
  };
}

export type Timeclock = ReturnType<typeof createTimeclock>;
