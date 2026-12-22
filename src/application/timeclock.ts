import { randomUUID } from 'node:crypto';
import { createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { checkCorrection, type Correction, type PunchMethod, type TimeEntry } from '../domain/time-entry.js';
import {
  closeEntry,
  findEntry,
  findOpenEntry,
  insertEntry,
  listEntries,
  supersedeEntry,
} from '../infrastructure/time-entries-store.js';

type ErrorCode = 'already_clocked_in' | 'not_clocked_in' | 'not_found' | 'entry_superseded' | 'validation_error';

export type Result = { ok: true; entry: TimeEntry } | { ok: false; code: ErrorCode; message: string };

export interface Punch {
  staffId: string;
  deviceId: string | null;
  method: PunchMethod;
}

/** Who changes the record of somebody else, and why. */
export interface Edit {
  staffId: string;
  requestId: string;
  reason: string;
}

export interface TimeclockDeps {
  pool: DbPool;
  outbox: Outbox;
  now: () => Date;
}

const isDuplicate = (error: unknown) => (error as { code?: unknown }).code === 'ER_DUP_ENTRY';
const refuse = (code: ErrorCode, message: string): Result => ({ ok: false, code, message });

/** Clock-in, clock-out, corrections and listing of the working-time record. Each change writes its event in the same transaction. */
export function createTimeclock({ pool, outbox, now }: TimeclockDeps) {
  const audit = createAudit(outbox);

  const sendPunch = (tx: PoolConnection, staffId: string, kind: 'in' | 'out', at: Date) =>
    outbox.enqueue(tx, 'timeclock.punched', { staff_id: staffId, kind, at: at.toISOString() });

  const writeAudit = (tx: PoolConnection, action: string, entry: TimeEntry, edit: Edit, original?: TimeEntry) =>
    audit(tx, {
      actor_kind: 'staff',
      actor_id: edit.staffId,
      action,
      entity: 'time_entry',
      entity_id: entry.id,
      data: {
        staff_id: entry.staffId,
        reason: edit.reason,
        clock_in_at: entry.clockInAt.toISOString(),
        clock_out_at: entry.clockOutAt?.toISOString() ?? '',
        ...(original && {
          corrects_id: original.id,
          before_clock_in_at: original.clockInAt.toISOString(),
          before_clock_out_at: original.clockOutAt?.toISOString() ?? '',
        }),
      },
      request_id: edit.requestId,
    });

  /** Writes a copy of the original with other times and marks the original superseded. */
  async function replace(
    tx: PoolConnection,
    original: TimeEntry,
    times: { clockInAt: Date; clockOutAt: Date | null },
    edit: Edit,
    at: Date,
  ): Promise<Result> {
    const entry: TimeEntry = {
      ...original,
      ...times,
      id: randomUUID(),
      method: 'owner',
      editedBy: edit.staffId,
      editReason: edit.reason,
      correctsId: original.id,
      supersededAt: null,
    };
    await supersedeEntry(tx, original.id, at);
    await insertEntry(tx, entry, at);
    if (!original.clockOutAt && entry.clockOutAt) await sendPunch(tx, entry.staffId, 'out', entry.clockOutAt);
    await writeAudit(tx, 'timeclock.corrected', entry, edit, original);
    return { ok: true, entry };
  }

  return {
    /** Opens an entry for the person. Refuses a second open entry. With an edit, somebody else clocks them in. */
    async clockIn(punch: Punch, edit?: Edit): Promise<Result> {
      const at = now();
      const entry: TimeEntry = {
        id: randomUUID(),
        staffId: punch.staffId,
        clockInAt: at,
        clockOutAt: null,
        deviceId: punch.deviceId,
        method: punch.method,
        editedBy: edit?.staffId ?? null,
        editReason: edit?.reason ?? null,
        correctsId: null,
        supersededAt: null,
      };
      try {
        await withTransaction(pool, async (tx) => {
          await insertEntry(tx, entry, at);
          await sendPunch(tx, punch.staffId, 'in', at);
          if (edit) await writeAudit(tx, 'timeclock.clocked_in', entry, edit);
        });
      } catch (error) {
        if (isDuplicate(error)) return refuse('already_clocked_in', 'Already clocked in');
        throw error;
      }
      return { ok: true, entry };
    },

    /** Closes the open entry of the person. With an edit, somebody else closes it: the original stays as it was. */
    clockOut(staffId: string, edit?: Edit): Promise<Result> {
      const at = now();
      return withTransaction(pool, async (tx): Promise<Result> => {
        const open = await findOpenEntry(tx, staffId);
        if (!open) return refuse('not_clocked_in', 'Not clocked in');
        if (edit) return replace(tx, open, { clockInAt: open.clockInAt, clockOutAt: at }, edit, at);
        await closeEntry(tx, open.id, at);
        await sendPunch(tx, staffId, 'out', at);
        return { ok: true, entry: { ...open, clockOutAt: at } };
      });
    },

    /** Writes a corrected copy of an entry and marks the original superseded; the original times are never changed. */
    correct(id: string, correction: Correction, editor: Omit<Edit, 'reason'>): Promise<Result> {
      const at = now();
      return withTransaction(pool, async (tx): Promise<Result> => {
        const original = await findEntry(tx, id);
        if (!original) return refuse('not_found', 'Entry not found');
        if (original.supersededAt) return refuse('entry_superseded', 'Entry already corrected');
        const check = checkCorrection(original, correction, at);
        if (!check.ok) return refuse('validation_error', check.message);
        const { clockInAt, clockOutAt } = check;
        return replace(tx, original, { clockInAt, clockOutAt }, { ...editor, reason: correction.reason }, at);
      });
    },

    /** Entries whose clock-in is in [from, to), of one person or of everyone. */
    list(filter: { from: Date; to: Date; staffId: string | undefined }): Promise<TimeEntry[]> {
      return listEntries(pool, filter);
    },
  };
}

export type Timeclock = ReturnType<typeof createTimeclock>;
