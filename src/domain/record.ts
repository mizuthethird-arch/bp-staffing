import { madridClock } from './madrid-time.js';
import type { TimeEntry } from './time-entry.js';

/** Names of the staff by id. */
export type Names = ReadonlyMap<string, string>;

export const RECORD_HEADER = [
  'Empleado',
  'Fecha',
  'Entrada',
  'Salida',
  'Horas',
  'Método',
  'Estado',
  'Corregido por',
  'Motivo',
  'Corrige a',
];

function stamp(at: Date): string {
  const clock = madridClock(at);
  return `${clock.date} ${clock.time}`;
}

const hoursText = (ms: number): string => (ms / 3_600_000).toFixed(2).replace('.', ',');

const workedMs = ({ clockInAt, clockOutAt }: TimeEntry): number =>
  clockOutAt ? clockOutAt.getTime() - clockInAt.getTime() : 0;

const hours = (entry: TimeEntry): string => (entry.clockOutAt ? hoursText(workedMs(entry)) : '');

function status(entry: TimeEntry): string {
  if (entry.supersededAt) return 'sustituido';
  return entry.correctsId ? 'corregido' : 'original';
}

/** One line of the working-time record for an inspection: Madrid times, hours with a decimal comma and the correction history. */
export function recordRow(entry: TimeEntry, names: Names): string[] {
  return [
    names.get(entry.staffId) ?? entry.staffId,
    madridClock(entry.clockInAt).date,
    stamp(entry.clockInAt),
    entry.clockOutAt ? stamp(entry.clockOutAt) : '',
    hours(entry),
    entry.method,
    status(entry),
    entry.editedBy ? (names.get(entry.editedBy) ?? entry.editedBy) : '',
    entry.editReason ?? '',
    entry.correctsId ?? '',
  ];
}

function openNote(count: number): string {
  if (count === 0) return '';
  return count === 1 ? '1 registro sin salida' : `${String(count)} registros sin salida`;
}

/** One line per person with the hours of the month, by name. Superseded entries and those without a clock-out do not count. */
export function totalRows(entries: TimeEntry[], names: Names, month: string): string[][] {
  return [...new Set(entries.map(({ staffId }) => staffId))]
    .map((id) => ({ id, name: names.get(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id))
    .map(({ id, name }) => {
      const current = entries.filter(({ staffId, supersededAt }) => staffId === id && !supersededAt);
      const ms = current.reduce((sum, entry) => sum + workedMs(entry), 0);
      const open = current.filter(({ clockOutAt }) => !clockOutAt).length;
      return [name, `Total ${month}`, '', '', hoursText(ms), '', 'total', '', openNote(open), ''];
    });
}
