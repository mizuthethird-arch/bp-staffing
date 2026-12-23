import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import { shiftsCalendar } from '../domain/ics.js';
import { addDays, madridDay } from '../domain/madrid-time.js';
import { fitsWeek, hasOverlap, isMonday, type NewShift, type Shift } from '../domain/rota.js';
import {
  findCalendarOwner,
  findPublishedAt,
  hasCalendar,
  listNeighbourShifts,
  listShiftsOf,
  listWeekShifts,
  publishWeek,
  replaceShifts,
  saveCalendar,
} from '../infrastructure/rota-store.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const FEED_PAST_DAYS = 30;

export interface RotaWeek {
  week: string;
  publishedAt: Date | null;
  shifts: Shift[];
}

export type PublishResult = { ok: true; rota: RotaWeek } | { ok: false; code: 'validation_error' | 'shifts_overlap' };

export interface RotaDeps {
  pool: DbPool;
  outbox: Outbox;
  now: () => Date;
}

const hashOf = (token: string): Buffer => createHash('sha256').update(token).digest();

/** The planned shifts of each week, and the calendar feed of each person. */
export function createRota({ pool, outbox, now }: RotaDeps) {
  const audit = createAudit(outbox);

  return {
    async read(week: string): Promise<RotaWeek> {
      return { week, publishedAt: await findPublishedAt(pool, week), shifts: await listWeekShifts(pool, week) };
    },

    /** Replaces the shifts of a week. */
    async publish(
      week: string,
      newShifts: readonly NewShift[],
      editor: { staffId: string; requestId: string },
    ): Promise<PublishResult> {
      if (!isMonday(week) || !newShifts.every((shift) => fitsWeek(shift, week))) {
        return { ok: false, code: 'validation_error' };
      }
      const at = now();
      return withTransaction(pool, async (tx): Promise<PublishResult> => {
        const weekEnd = new Date(madridDay(addDays(week, 7)).getTime() + DAY_MS);
        const neighbours = await listNeighbourShifts(tx, week, madridDay(week), weekEnd);
        if (hasOverlap([...newShifts, ...neighbours])) {
          return { ok: false, code: 'shifts_overlap' };
        }
        await publishWeek(tx, week, at);
        await replaceShifts(
          tx,
          week,
          newShifts.map((shift) => ({ ...shift, id: randomUUID() })),
        );
        await audit(tx, {
          actor_kind: 'staff',
          actor_id: editor.staffId,
          action: 'rota.published',
          entity: 'rota_week',
          entity_id: week,
          data: { shifts: String(newShifts.length) },
          request_id: editor.requestId,
        });
        return { ok: true, rota: { week, publishedAt: at, shifts: await listWeekShifts(tx, week) } };
      });
    },

    async readOwn(staffId: string): Promise<{ shifts: Shift[]; hasCalendar: boolean }> {
      return { shifts: await listShiftsOf(pool, staffId, now()), hasCalendar: await hasCalendar(pool, staffId) };
    },

    /** Makes a new secret for the feed of a person. The one before stops working. */
    async createCalendar(staffId: string): Promise<string> {
      const token = randomBytes(32).toString('base64url');
      await saveCalendar(pool, staffId, hashOf(token), now());
      return token;
    },

    /** The feed behind a secret, or null when nobody has it. */
    async calendar(token: string): Promise<string | null> {
      const staffId = await findCalendarOwner(pool, hashOf(token));
      if (staffId === null) return null;
      const from = new Date(now().getTime() - FEED_PAST_DAYS * DAY_MS);
      return shiftsCalendar(await listShiftsOf(pool, staffId, from), now());
    },
  };
}

export type RotaService = ReturnType<typeof createRota>;
