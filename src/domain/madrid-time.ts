const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The Europe/Madrid wall clock of an instant: date as YYYY-MM-DD and time as HH:MM. */
export function madridClock(at: Date): { date: string; time: string } {
  const p = Object.fromEntries(parts.formatToParts(at).map((part) => [part.type, part.value]));
  return {
    date: `${String(p['year'])}-${String(p['month'])}-${String(p['day'])}`,
    time: `${String(p['hour'])}:${String(p['minute'])}`,
  };
}

/** The instant a calendar day (YYYY-MM-DD) starts in Europe/Madrid. */
export function madridDay(date: string): Date {
  const guess = new Date(`${date}T00:00:00Z`);
  const local = madridClock(guess);
  const shown = Date.UTC(
    Number(local.date.slice(0, 4)),
    Number(local.date.slice(5, 7)) - 1,
    Number(local.date.slice(8, 10)),
    Number(local.time.slice(0, 2)),
    Number(local.time.slice(3, 5)),
  );
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

/** The instants [from, to) of a calendar month (YYYY-MM) in Europe/Madrid. */
export function madridMonth(month: string): { from: Date; to: Date } {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return {
    from: madridDay(`${month}-01`),
    to: madridDay(new Date(Date.UTC(year, index, 1)).toISOString().slice(0, 10)),
  };
}

export function addDays(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** Every day from the first to the last, both included, up to a limit. Empty when the last is before the first. */
export function daysBetween(first: string, last: string, limit = 366): string[] {
  const days: string[] = [];
  for (let day = first; day <= last && days.length < limit; day = addDays(day, 1)) days.push(day);
  return days;
}
