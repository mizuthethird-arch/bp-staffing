import type { Shift } from './rota.js';

const MAX_LINE_BYTES = 73;

const stamp = (at: Date): string => at.toISOString().replace(/[-:]|\.\d{3}/g, '');
const escapeText = (text: string): string => text.replace(/[\\;,]/g, '\\$&').replace(/[\r\n]+/g, ' ');

/** Breaks a long line as RFC 5545 asks, without cutting a character. */
function fold(line: string): string {
  let bytes = 0;
  let folded = '';
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > MAX_LINE_BYTES) {
      folded += '\r\n ';
      bytes = 0;
    }
    folded += character;
    bytes += size;
  }
  return folded;
}

/** The iCalendar file with the shifts of one person. */
export function shiftsCalendar(shifts: readonly Shift[], now: Date): string {
  const events = shifts.flatMap((shift) => [
    'BEGIN:VEVENT',
    `UID:${shift.id}@barpraza`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(shift.startsAt)}`,
    `DTEND:${stamp(shift.endsAt)}`,
    `SUMMARY:${escapeText(`Turno: ${shift.role}`)}`,
    'LOCATION:Bar Praza',
    'END:VEVENT',
  ]);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bar Praza//Turnos//ES',
    'X-WR-CALNAME:Turnos Bar Praza',
    'REFRESH-INTERVAL;VALUE=DURATION:PT4H',
    ...events,
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
