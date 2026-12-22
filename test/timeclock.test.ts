import { expectMatchesOpenApi } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrf, outboxOf, PIN, startHarness, type Harness } from './helpers.js';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const clockIn = async (sub: string) =>
  request(h.app)
    .post('/api/v1/timeclock/clock-in')
    .set('Cookie', await h.staffCookie(sub))
    .use(csrf)
    .send({ pin: PIN });
const clockOut = async (sub: string) =>
  request(h.app)
    .post('/api/v1/timeclock/clock-out')
    .set('Cookie', await h.staffCookie(sub))
    .use(csrf)
    .send({ pin: PIN });

describe('POST /timeclock/clock-in', () => {
  it('opens an entry for the signed-in person at the current time', async () => {
    h.clock.now = new Date('2026-12-07T08:00:00.000Z');
    const res = await clockIn('staff-in');
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'staffing', 'postTimeclockClockIn');
    expect(res.body).toMatchObject({
      staff_id: 'staff-in',
      staff_name: 'staff-in',
      clock_in_at: '2026-12-07T08:00:00.000Z',
      clock_out_at: null,
      method: 'pin',
      corrects_id: null,
      superseded: false,
    });
  });

  it('answers 409 already_clocked_in when the person is already clocked in', async () => {
    await clockIn('staff-double');
    const res = await clockIn('staff-double');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('already_clocked_in');
    expectMatchesOpenApi(res, 'staffing', 'postTimeclockClockIn');
    const [rows] = await h.db.pool.query<RowDataPacket[]>('SELECT id FROM time_entries WHERE staff_id = ?', [
      'staff-double',
    ]);
    expect(rows).toHaveLength(1);
  });

  it('writes timeclock.punched with kind in to the outbox', async () => {
    h.clock.now = new Date('2026-12-07T09:00:00.000Z');
    await clockIn('staff-event');
    const events = await outboxOf(h.db, 'timeclock.punched');
    expect(events.map((event) => event.data)).toContainEqual({
      staff_id: 'staff-event',
      kind: 'in',
      at: '2026-12-07T09:00:00.000Z',
    });
  });
});

describe('POST /timeclock/clock-out', () => {
  it('closes the open entry of the person', async () => {
    h.clock.now = new Date('2026-12-07T08:00:00.000Z');
    await clockIn('staff-out');
    h.clock.now = new Date('2026-12-07T16:30:00.000Z');
    const res = await clockOut('staff-out');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'postTimeclockClockOut');
    expect(res.body).toMatchObject({
      staff_id: 'staff-out',
      clock_in_at: '2026-12-07T08:00:00.000Z',
      clock_out_at: '2026-12-07T16:30:00.000Z',
    });
    const events = await outboxOf(h.db, 'timeclock.punched');
    expect(events.map((event) => event.data)).toContainEqual({
      staff_id: 'staff-out',
      kind: 'out',
      at: '2026-12-07T16:30:00.000Z',
    });
  });

  it('answers 409 not_clocked_in when there is no open entry', async () => {
    const res = await clockOut('staff-never');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_clocked_in');
    expectMatchesOpenApi(res, 'staffing', 'postTimeclockClockOut');
  });

  it('lets the person clock in again after clocking out', async () => {
    await clockIn('staff-again');
    await clockOut('staff-again');
    const res = await clockIn('staff-again');
    expect(res.status).toBe(201);
  });
});

describe('PATCH /timeclock/entries/{id}', () => {
  it('writes a corrected entry and keeps the original row unchanged', async () => {
    h.clock.now = new Date('2026-12-07T08:00:00.000Z');
    const opened = await clockIn('staff-fix');
    h.clock.now = new Date('2026-12-07T15:00:00.000Z');
    await clockOut('staff-fix');
    const id = String(opened.body.id);

    const res = await request(h.app)
      .patch(`/api/v1/timeclock/entries/${id}`)
      .set('Cookie', await h.ownerCookie())
      .use(csrf)
      .send({ clock_in_at: '2026-12-07T07:45:00.000Z', reason: 'Llegó antes, olvidó fichar' });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'patchTimeclockEntriesById');
    expect(res.body).toMatchObject({
      staff_id: 'staff-fix',
      clock_in_at: '2026-12-07T07:45:00.000Z',
      clock_out_at: '2026-12-07T15:00:00.000Z',
      corrects_id: id,
      edited_by: 'owner-1',
      edited_by_name: 'Olga Vega',
      edit_reason: 'Llegó antes, olvidó fichar',
      superseded: false,
    });
    expect(res.body.id).not.toBe(id);

    const [rows] = await h.db.pool.query<RowDataPacket[]>('SELECT * FROM time_entries WHERE id = ?', [id]);
    expect(rows[0]).toMatchObject({
      clock_in_at: new Date('2026-12-07T08:00:00.000Z'),
      clock_out_at: new Date('2026-12-07T15:00:00.000Z'),
      edited_by: null,
      edit_reason: null,
    });
    expect(rows[0]?.['superseded_at']).toBeInstanceOf(Date);
  });

  it('answers 409 entry_superseded when the original is corrected a second time', async () => {
    const opened = await clockIn('staff-twice');
    const id = String(opened.body.id);
    const owner = await h.ownerCookie();
    const body = { clock_in_at: '2026-12-07T07:00:00.000Z', reason: 'Hora real de entrada' };
    await request(h.app).patch(`/api/v1/timeclock/entries/${id}`).set('Cookie', owner).use(csrf).send(body);
    const res = await request(h.app).patch(`/api/v1/timeclock/entries/${id}`).set('Cookie', owner).use(csrf).send(body);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('entry_superseded');
  });

  it('answers 404 not_found for an unknown entry', async () => {
    const res = await request(h.app)
      .patch('/api/v1/timeclock/entries/00000000-0000-4000-8000-000000000000')
      .set('Cookie', await h.ownerCookie())
      .use(csrf)
      .send({ clock_in_at: '2026-12-07T07:00:00.000Z', reason: 'No existe' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
    expectMatchesOpenApi(res, 'staffing', 'patchTimeclockEntriesById');
  });
});

describe('GET /timeclock/entries', () => {
  it('lists the month of the caller, oldest first', async () => {
    h.clock.now = new Date('2026-11-03T08:00:00.000Z');
    await clockIn('staff-list');
    h.clock.now = new Date('2026-11-03T14:00:00.000Z');
    await clockOut('staff-list');
    const res = await request(h.app)
      .get('/api/v1/timeclock/entries?month=2026-11')
      .set('Cookie', await h.staffCookie('staff-list'));
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
    expect(res.body.items).toEqual([
      expect.objectContaining({ staff_id: 'staff-list', clock_out_at: '2026-11-03T14:00:00.000Z' }),
    ]);
  });

  it.each([
    ['no month', ''],
    ['a bad month', '?month=2026-13'],
    ['an unknown filter', '?month=2026-11&x=1'],
    ['an unknown format', '?month=2026-11&format=xls'],
  ])('answers 400 validation_error for %s', async (_name, query) => {
    const res = await request(h.app)
      .get(`/api/v1/timeclock/entries${query}`)
      .set('Cookie', await h.staffCookie('staff-list'));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'staffing', 'getTimeclockEntries');
  });
});

describe('PATCH /timeclock/entries/{id} validation', () => {
  it.each([
    ['no reason', { clock_in_at: '2026-12-07T07:00:00.000Z' }],
    ['a blank reason', { clock_in_at: '2026-12-07T07:00:00.000Z', reason: '   ' }],
    ['a reason longer than 500', { clock_in_at: '2026-12-07T07:00:00.000Z', reason: 'x'.repeat(501) }],
    ['no time', { reason: 'Sin horas' }],
    ['a time that is not a date', { clock_in_at: 'ayer', reason: 'Mal formato' }],
    ['an unknown field', { clock_in_at: '2026-12-07T07:00:00.000Z', reason: 'Campo extra', staff_id: 'x' }],
    ['a clock-out before the clock-in', { clock_out_at: '2026-12-07T06:00:00.000Z', reason: 'Salida antes de entrar' }],
    ['a time in the future', { clock_out_at: '2026-12-31T06:00:00.000Z', reason: 'Futuro' }],
  ])('answers 400 validation_error for %s and leaves the entry as it was', async (_name, body) => {
    h.clock.now = new Date('2026-12-07T08:00:00.000Z');
    const opened = await clockIn(`staff-v-${_name.length}-${Object.keys(body).length}`);
    h.clock.now = new Date('2026-12-07T12:00:00.000Z');
    const res = await request(h.app)
      .patch(`/api/v1/timeclock/entries/${String(opened.body.id)}`)
      .set('Cookie', await h.ownerCookie())
      .use(csrf)
      .send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'staffing', 'patchTimeclockEntriesById');
    const [rows] = await h.db.pool.query<RowDataPacket[]>('SELECT superseded_at FROM time_entries WHERE id = ?', [
      opened.body.id,
    ]);
    expect(rows[0]?.['superseded_at']).toBeNull();
  });
});

describe('GET /timeclock/entries for the owner', () => {
  it('lists everyone, or one person with staff_id', async () => {
    const owner = await h.ownerCookie();
    const all = await request(h.app).get('/api/v1/timeclock/entries?month=2026-12').set('Cookie', owner);
    expect(new Set(all.body.items.map((item: { staff_id: string }) => item.staff_id)).size).toBeGreaterThan(1);
    const one = await request(h.app)
      .get('/api/v1/timeclock/entries?month=2026-12&staff_id=staff-fix')
      .set('Cookie', owner);
    expect(one.body.items.map((item: { staff_id: string }) => item.staff_id)).toEqual(['staff-fix', 'staff-fix']);
    expectMatchesOpenApi(one, 'staffing', 'getTimeclockEntries');
  });
});
