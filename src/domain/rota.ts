import { addDays, madridDay } from './madrid-time.js';

export interface NewShift {
  staffId: string | null;
  role: string;
  startsAt: Date;
  endsAt: Date;
}

export interface Shift extends NewShift {
  id: string;
}

const MAX_SHIFT_MS = 16 * 60 * 60 * 1000;
const MONDAY = 1;

export function isMonday(date: string): boolean {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === MONDAY;
}

/** True when the shift starts in the week and lasts between a moment and 16 hours. */
export function fitsWeek(shift: NewShift, week: string): boolean {
  const lasts = shift.endsAt.getTime() - shift.startsAt.getTime();
  return (
    shift.startsAt >= madridDay(week) &&
    shift.startsAt < madridDay(addDays(week, 7)) &&
    lasts > 0 &&
    lasts <= MAX_SHIFT_MS
  );
}

/** True when one person has two shifts at once. Shifts nobody covers may overlap. */
export function hasOverlap(shifts: readonly NewShift[]): boolean {
  const covered = shifts.filter(({ staffId }) => staffId !== null);
  return covered.some((shift, index) =>
    covered
      .slice(index + 1)
      .some(
        (other) => other.staffId === shift.staffId && other.startsAt < shift.endsAt && shift.startsAt < other.endsAt,
      ),
  );
}
