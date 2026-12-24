import { expectMatchesOpenApi } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { totalRows } from '../src/domain/record.js';
import type { TimeEntry } from '../src/domain/time-entry.js';
import { IdentityUnavailable } from '../src/infrastructure/identity-client.js';
import { csrf, outboxOf, PIN, startHarness, type Harness } from './helpers.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});
beforeEach(async () => {
  h.identity.checkPin.mockReset();
  h.identity.listStaff.mockReset();
  await h.db.pool.query('DELETE FROM time_entries');
  await h.db.pool.query('DELETE FROM outbox');
});
afterAll(() => h.close());

async function punchAt(path: 'clock-in' | 'clock-out', sub: string, at: string) {
  h.clock.now = new Date(at);
  return request(h.app)
    .post(`/api/v1/timeclock/${path}`)
    .set('Cookie', await h.staffCookie(sub))
    .use(csrf)
    .send({ pin: PIN });
}

async function correct(id: string, body: object) {
  return request(h.app)
    .patch(`/api/v1/timeclock/entries/${id}`)
    .set('Cookie', await h.ownerCookie())
    .use(csrf)
    .send(body);
}

const list = (query: string, cookie: string) =>
  request(h.app).get(`/api/v1/timeclock/entries?${query}`).set('Cookie', cookie).buffer(true);

const punches = async () => (await outboxOf(h.db, 'timeclock.punched')).map((event) => event.data);

/** The text of a PDF without its line breaks and spaces, so a wrapped line reads as one. */
const pdfText = (body: unknown) =>
  [...(body as Buffer).toString('latin1').matchAll(/\((.*)\) Tj/g)]
    .map((match) => String(match[1]))
    .join('')
    .replaceAll(' ', '');

describe('a shift that ends after midnight', () => {
  it('is one entry of 5 hours in the month of its clock-in, also on the last night of a month', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-11-30T21:00:00.000Z');
    const closed = await punchAt('clock-out', 'marta', '2026-12-01T02:00:00.000Z');
    expect(closed.status).toBe(200);
    expect(closed.body.id).toBe(opened.body.id);

    const owner = await h.ownerCookie();
    const november = await list('month=2026-11', owner);
    expect(november.body.items).toEqual([
      expect.objectContaining({
        id: opened.body.id,
        clock_in_at: '2026-11-30T21:00:00.000Z',
        clock_out_at: '2026-12-01T02:00:00.000Z',
      }),
    ]);
    expect((await list('month=2026-12', owner)).body.items).toEqual([]);

    const csv = await list('month=2026-11&format=csv', owner);
    expect(csv.text.split('\r\n')[1]).toBe(
      'Marta Ríos,2026-11-30,2026-11-30 22:00,2026-12-01 03:00,"5,00",pin,original,,,',
    );
  });

  it('belongs to the next month when the clock-in is after midnight in Madrid', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-08-31T22:30:00.000Z');
    const owner = await h.ownerCookie();
    expect((await list('month=2026-08', owner)).body.items).toEqual([]);
    expect((await list('month=2026-09', owner)).body.items).toEqual([expect.objectContaining({ id: opened.body.id })]);
  });
});

describe('a clock-out forgotten yesterday', () => {
  it('is closed by the owner with a reason, keeps the original open and lets the person clock in again', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-06T08:00:00.000Z');
    const forgotten = await punchAt('clock-in', 'marta', '2026-12-07T08:00:00.000Z');
    expect(forgotten.status).toBe(409);

    const res = await correct(String(opened.body.id), {
      clock_out_at: '2026-12-06T16:00:00.000Z',
      reason: 'Olvidó fichar la salida',
    });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'patchTimeclockEntriesById');
    expect(res.body).toMatchObject({ clock_out_at: '2026-12-06T16:00:00.000Z', corrects_id: opened.body.id });

    const again = await punchAt('clock-in', 'marta', '2026-12-07T08:05:00.000Z');
    expect(again.status).toBe(201);
    const { items } = (await list('month=2026-12', await h.ownerCookie())).body;
    expect(items).toHaveLength(3);
    expect(items).toContainEqual(
      expect.objectContaining({ id: opened.body.id, clock_out_at: null, superseded: true, method: 'pin' }),
    );
  });
});

describe('the event of a correction', () => {
  it('is timeclock.punched kind out at the corrected time when it closes an open entry', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-06T08:00:00.000Z');
    h.clock.now = new Date('2026-12-07T09:00:00.000Z');
    await correct(String(opened.body.id), { clock_out_at: '2026-12-06T16:00:00.000Z', reason: 'Olvidó fichar' });
    expect((await punches()).filter((data) => data['kind'] === 'out')).toEqual([
      { staff_id: 'marta', kind: 'out', at: '2026-12-06T16:00:00.000Z' },
    ]);
  });

  it('is not sent when the entry was closed already', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-07T08:00:00.000Z');
    await punchAt('clock-out', 'marta', '2026-12-07T16:00:00.000Z');
    const before = await punches();
    const res = await correct(String(opened.body.id), {
      clock_out_at: '2026-12-07T15:00:00.000Z',
      reason: 'Salió antes',
    });
    expect(res.status).toBe(200);
    expect(await punches()).toEqual(before);
  });

  it('is not sent when the entry stays open', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-07T08:00:00.000Z');
    const before = await punches();
    const res = await correct(String(opened.body.id), {
      clock_in_at: '2026-12-07T07:30:00.000Z',
      reason: 'Entró antes',
    });
    expect(res.status).toBe(200);
    expect(res.body.clock_out_at).toBeNull();
    expect(await punches()).toEqual(before);
  });
});

describe('names in the record', () => {
  it('has the name of the person and of the editor in every entry', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-07T08:00:00.000Z');
    await punchAt('clock-out', 'marta', '2026-12-07T16:00:00.000Z');
    await correct(String(opened.body.id), { clock_in_at: '2026-12-07T07:45:00.000Z', reason: 'Entró antes' });
    const res = await list('month=2026-12', await h.ownerCookie());
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
    expect(res.body.items).toEqual([
      expect.objectContaining({ staff_name: 'Marta Ríos', edited_by: 'owner-1', edited_by_name: 'Olga Vega' }),
      expect.objectContaining({ staff_name: 'Marta Ríos', edited_by: null, edited_by_name: null }),
    ]);
  });

  it('still names a person who is not active any more', async () => {
    await punchAt('clock-in', 'berta', '2026-12-07T08:00:00.000Z');
    const res = await list('month=2026-12', await h.ownerCookie());
    expect(res.body.items).toEqual([expect.objectContaining({ staff_id: 'berta', staff_name: 'Berta Lago' })]);
  });

  it('gives the id of a person or an editor identity does not know', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-07T08:00:00.000Z');
    await correct(String(opened.body.id), { clock_in_at: '2026-12-07T07:45:00.000Z', reason: 'Entró antes' });
    h.identity.listStaff.mockResolvedValue([]);
    const owner = await h.ownerCookie();
    const res = await list('month=2026-12', owner);
    expect(res.body.items).toContainEqual(expect.objectContaining({ staff_name: 'marta', edited_by_name: 'owner-1' }));
    const csv = await list('month=2026-12&format=csv', owner);
    expect(csv.text).toContain('marta,2026-12-07');
    expect(csv.text).toContain(',owner-1,');
  });
});

describe('people to choose from', () => {
  it('are the active people for someone with schedule.manage', async () => {
    const res = await list('month=2026-12', await h.ownerCookie());
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
    expect(res.body.people).toEqual([
      { id: 'ana', name: 'Ana Núñez' },
      { id: 'luis', name: 'Luis Gil' },
      { id: 'marta', name: 'Marta Ríos' },
      { id: 'owner-1', name: 'Olga Vega' },
      { id: 'pablo', name: 'Pablo Soto' },
    ]);
  });

  it('are nobody for the rest of the staff', async () => {
    const res = await list('month=2026-12', await h.staffCookie('marta'));
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
    expect(res.body.people).toEqual([]);
    expect(res.text).not.toContain('Pablo Soto');
  });
});

describe('while identity is down', () => {
  it.each(['json', 'csv', 'pdf'])('GET as %s answers 503 with Retry-After', async (format) => {
    h.identity.listStaff.mockRejectedValue(new IdentityUnavailable('down'));
    const res = await list(`month=2026-12&format=${format}`, await h.ownerCookie());
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('identity_unavailable');
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    expect(res.headers['content-disposition']).toBeUndefined();
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
  });

  it('PATCH answers 503 with Retry-After and corrects nothing', async () => {
    const opened = await punchAt('clock-in', 'marta', '2026-12-07T08:00:00.000Z');
    h.clock.now = new Date('2026-12-07T17:00:00.000Z');
    h.identity.listStaff.mockRejectedValue(new IdentityUnavailable('down'));
    const res = await correct(String(opened.body.id), {
      clock_out_at: '2026-12-07T16:00:00.000Z',
      reason: 'Olvidó fichar',
    });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('identity_unavailable');
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    expectMatchesOpenApi(res, 'staffing', 'patchTimeclockEntriesById');

    h.identity.listStaff.mockReset();
    const { items } = (await list('month=2026-12', await h.ownerCookie())).body;
    expect(items).toEqual([expect.objectContaining({ id: opened.body.id, superseded: false })]);
    expect(await outboxOf(h.db, 'audit.entry')).toEqual([]);
  });
});

describe('a long reason in the PDF', () => {
  it('is wholly in the file, with 500 characters', async () => {
    const reason = Array.from({ length: 100 }, (_, i) => `m${String(i).padStart(3, '0')}`)
      .join(' ')
      .padEnd(500, 'z');
    expect(reason).toHaveLength(500);
    const opened = await punchAt('clock-in', 'marta', '2026-12-06T08:00:00.000Z');
    h.clock.now = new Date('2026-12-07T09:00:00.000Z');
    const corrected = await correct(String(opened.body.id), { clock_out_at: '2026-12-06T16:00:00.000Z', reason });
    expect(corrected.status).toBe(200);
    const res = await list('month=2026-12&format=pdf', await h.ownerCookie());
    expect(res.status).toBe(200);
    expect(pdfText(res.body)).toContain(reason.replaceAll(' ', ''));
  });
});

describe('totalRows', () => {
  const NAMES = new Map([
    ['ana', 'Ana Núñez'],
    ['luis', 'Luis Gil'],
  ]);

  const entry = (
    staffId: string,
    clockIn: string,
    clockOut: string | null,
    more: Partial<TimeEntry> = {},
  ): TimeEntry => ({
    id: `${staffId}-${clockIn}`,
    staffId,
    clockInAt: new Date(clockIn),
    clockOutAt: clockOut === null ? null : new Date(clockOut),
    deviceId: null,
    method: 'pin',
    editedBy: null,
    editReason: null,
    correctsId: null,
    supersededAt: null,
    ...more,
  });

  const total = (name: string, hours: string, note = '') => [
    name,
    'Total 2026-10',
    '',
    '',
    hours,
    '',
    'total',
    '',
    note,
    '',
  ];

  it('is empty without entries', () => {
    expect(totalRows([], NAMES, '2026-10')).toEqual([]);
  });

  it('gives one line per person with the sum of their hours', () => {
    const entries = [
      entry('luis', '2026-10-05T08:00:00.000Z', '2026-10-05T12:15:00.000Z'),
      entry('ana', '2026-10-05T09:00:00.000Z', '2026-10-05T17:30:00.000Z'),
      entry('ana', '2026-10-06T09:00:00.000Z', '2026-10-06T13:00:00.000Z'),
    ];
    expect(totalRows(entries, NAMES, '2026-10')).toEqual([total('Ana Núñez', '12,50'), total('Luis Gil', '4,25')]);
  });

  it('adds the exact times and rounds only the sum', () => {
    const entries = [
      entry('ana', '2026-10-05T08:00:00.000Z', '2026-10-05T08:20:00.000Z'),
      entry('ana', '2026-10-06T08:00:00.000Z', '2026-10-06T08:20:00.000Z'),
      entry('ana', '2026-10-07T08:00:00.000Z', '2026-10-07T08:20:00.000Z'),
    ];
    expect(totalRows(entries, NAMES, '2026-10')).toEqual([total('Ana Núñez', '1,00')]);
  });

  it('leaves out superseded entries, closed or open', () => {
    const supersededAt = new Date('2026-10-07T09:00:00.000Z');
    const entries = [
      entry('ana', '2026-10-05T07:00:00.000Z', '2026-10-05T15:30:00.000Z', { supersededAt }),
      entry('ana', '2026-10-05T06:45:00.000Z', '2026-10-05T15:30:00.000Z'),
      entry('ana', '2026-10-06T07:00:00.000Z', null, { supersededAt }),
    ];
    expect(totalRows(entries, NAMES, '2026-10')).toEqual([total('Ana Núñez', '8,75')]);
  });

  it('gives 0,00 to a person whose listed entries are all superseded', () => {
    const superseded = entry('ana', '2026-10-05T07:00:00.000Z', '2026-10-05T15:00:00.000Z', {
      supersededAt: new Date('2026-10-07T09:00:00.000Z'),
    });
    expect(totalRows([superseded], NAMES, '2026-10')).toEqual([total('Ana Núñez', '0,00')]);
  });

  it('counts the open entries in the note and not in the hours', () => {
    const entries = [
      entry('ana', '2026-10-05T08:00:00.000Z', '2026-10-05T10:00:00.000Z'),
      entry('ana', '2026-10-06T08:00:00.000Z', null),
      entry('luis', '2026-10-06T08:00:00.000Z', null),
      entry('luis', '2026-10-07T08:00:00.000Z', null),
    ];
    expect(totalRows(entries, NAMES, '2026-10')).toEqual([
      total('Ana Núñez', '2,00', '1 registro sin salida'),
      total('Luis Gil', '0,00', '2 registros sin salida'),
    ]);
  });

  it('orders by name in Spanish and keeps people with the same name apart, by id', () => {
    const names = new Map([
      ['p1', 'Oscar'],
      ['p2', 'Ñoño'],
      ['p3', 'Nuria'],
      ['p4', 'Bea'],
      ['p6', 'Álvaro'],
      ['p5', 'Álvaro'],
    ]);
    const entries = [...names.keys()].map((id, i) =>
      entry(id, '2026-10-05T08:00:00.000Z', `2026-10-05T${String(10 + i)}:00:00.000Z`),
    );
    expect(totalRows(entries, names, '2026-10')).toEqual([
      total('Álvaro', '7,00'),
      total('Álvaro', '6,00'),
      total('Bea', '5,00'),
      total('Nuria', '4,00'),
      total('Ñoño', '3,00'),
      total('Oscar', '2,00'),
    ]);
  });

  it('gives the id of a person without a name', () => {
    const entries = [entry('s1', '2026-10-05T08:00:00.000Z', '2026-10-05T09:00:00.000Z')];
    expect(totalRows(entries, NAMES, '2026-10')).toEqual([total('s1', '1,00')]);
  });
});
