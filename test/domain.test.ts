import { describe, expect, it } from 'vitest';
import { madridClock, madridMonth } from '../src/domain/madrid-time.js';
import { recordRow } from '../src/domain/record.js';
import { checkCorrection, type TimeEntry } from '../src/domain/time-entry.js';

describe('madridMonth', () => {
  it('starts January at midnight in winter time (UTC+1)', () => {
    expect(madridMonth('2026-01')).toEqual({
      from: new Date('2025-12-31T23:00:00.000Z'),
      to: new Date('2026-01-31T23:00:00.000Z'),
    });
  });

  it('starts July at midnight in summer time (UTC+2)', () => {
    expect(madridMonth('2026-07').from).toEqual(new Date('2026-06-30T22:00:00.000Z'));
  });

  it('ends December at the next new year', () => {
    expect(madridMonth('2026-12').to).toEqual(new Date('2026-12-31T23:00:00.000Z'));
  });
});

describe('madridClock', () => {
  it('shows the Madrid date and time of an instant', () => {
    expect(madridClock(new Date('2026-03-29T01:30:00.000Z'))).toEqual({ date: '2026-03-29', time: '03:30' });
  });
});

describe('checkCorrection', () => {
  const now = new Date('2026-12-07T20:00:00.000Z');
  const original: TimeEntry = {
    id: 'e1',
    staffId: 's1',
    clockInAt: new Date('2026-12-07T08:00:00.000Z'),
    clockOutAt: null,
    deviceId: null,
    method: 'pin',
    editedBy: null,
    editReason: null,
    correctsId: null,
    supersededAt: null,
  };

  it('keeps the original times that are not given', () => {
    const out = new Date('2026-12-07T16:00:00.000Z');
    expect(checkCorrection(original, { clockOutAt: out, reason: 'olvido' }, now)).toEqual({
      ok: true,
      clockInAt: original.clockInAt,
      clockOutAt: out,
    });
  });

  it('refuses a clock-out before or at the clock-in', () => {
    expect(checkCorrection(original, { clockOutAt: original.clockInAt, reason: 'mal' }, now)).toMatchObject({
      ok: false,
    });
  });

  it('refuses a time in the future', () => {
    expect(
      checkCorrection(original, { clockInAt: new Date('2026-12-08T08:00:00.000Z'), reason: 'mal' }, now),
    ).toMatchObject({ ok: false });
    expect(
      checkCorrection(original, { clockOutAt: new Date('2026-12-08T08:00:00.000Z'), reason: 'mal' }, now),
    ).toMatchObject({ ok: false });
  });
});

describe('recordRow', () => {
  const entry: TimeEntry = {
    id: 'e1',
    staffId: 's1',
    clockInAt: new Date('2026-12-07T08:00:00.000Z'),
    clockOutAt: null,
    deviceId: 'd1',
    method: 'pin',
    editedBy: null,
    editReason: null,
    correctsId: null,
    supersededAt: null,
  };

  it('leaves the clock-out and the hours empty for an open entry', () => {
    const row = recordRow(entry, new Map());
    expect(row).toEqual(['s1', '2026-12-07', '2026-12-07 09:00', '', '', 'pin', 'original', '', '', '']);
  });

  it('names the person and the editor, or gives the id of someone without a name', () => {
    const corrected: TimeEntry = { ...entry, method: 'owner', editedBy: 'o1', editReason: 'olvido', correctsId: 'e0' };
    const names = new Map([
      ['s1', 'Ana Núñez'],
      ['o1', 'Olga Vega'],
    ]);
    const named = recordRow(corrected, names);
    expect(named[0]).toBe('Ana Núñez');
    expect(named[7]).toBe('Olga Vega');
    const unnamed = recordRow(corrected, new Map());
    expect(unnamed[0]).toBe('s1');
    expect(unnamed[7]).toBe('o1');
  });
});
