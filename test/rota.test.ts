import { expectMatchesOpenApi } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { shiftsCalendar } from '../src/domain/ics.js';
import { IdentityUnavailable } from '../src/infrastructure/identity-client.js';
import { csrf, ORIGIN, outboxOf, PEOPLE, startHarness, type Harness } from './helpers.js';

const WEEK = '2026-12-07';
let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());
beforeEach(async () => {
  h.clock.now = new Date('2026-12-07T08:00:00.000Z');
  for (const table of ['planned_shifts', 'rota_weeks', 'rota_calendars', 'outbox']) {
    await h.db.pool.query(`DELETE FROM ${table}`);
  }
});

const shift = (staff_id: string | null, starts_at: string, ends_at: string, role = 'Barra') => ({
  staff_id,
  role,
  starts_at,
  ends_at,
});
const MORNING = shift('ana', '2026-12-08T08:00:00.000Z', '2026-12-08T15:00:00.000Z');
const NIGHT = shift('luis', '2026-12-08T18:00:00.000Z', '2026-12-09T00:30:00.000Z', 'Cocina');

const put = async (shifts: object[], week = WEEK) =>
  request(h.app)
    .put('/api/v1/rota')
    .set('Cookie', await h.ownerCookie())
    .use(csrf)
    .send({ week, shifts });
const get = async (query: string) =>
  request(h.app)
    .get(`/api/v1/rota${query}`)
    .set('Cookie', await h.ownerCookie());
const own = async (sub: string, claims = {}) =>
  request(h.app)
    .get('/api/v1/me/rota')
    .set('Cookie', await h.staffCookie(sub, claims));
const newCalendar = async (sub: string) => {
  const res = await request(h.app)
    .post('/api/v1/me/rota/calendar')
    .set('Cookie', await h.staffCookie(sub))
    .use(csrf);
  expect(res.status).toBe(201);
  expectMatchesOpenApi(res, 'staffing', 'postMeRotaCalendar');
  return String(res.body.url);
};
const feed = (url: string) => request(h.app).get(url.replace(ORIGIN, ''));

describe('the rota of a week', () => {
  it('is empty until somebody publishes it', async () => {
    const res = await get(`?week=${WEEK}`);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'getRota');
    expect(res.body).toMatchObject({ week: WEEK, published_at: null, shifts: [] });
    expect(res.body.people.map(({ id }: { id: string }) => id)).toEqual(['ana', 'luis', 'marta', 'owner-1', 'pablo']);
  });

  it('publishes the shifts by start, with one nobody covers yet, and records it', async () => {
    const free = shift(null, '2026-12-08T10:00:00.000Z', '2026-12-08T14:00:00.000Z');
    const res = await put([NIGHT, MORNING, free, free]);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'putRota');
    expect(res.body.published_at).toBe('2026-12-07T08:00:00.000Z');
    expect(res.body.shifts).toMatchObject([
      { ...MORNING, staff_name: 'Ana Núñez' },
      { staff_id: null, staff_name: null },
      { staff_id: null, staff_name: null },
      { ...NIGHT, staff_name: 'Luis Gil' },
    ]);
    expect((await get(`?week=${WEEK}`)).body).toEqual(res.body);
    expect((await outboxOf(h.db, 'audit.entry')).map(({ data }) => data)).toMatchObject([
      { action: 'rota.published', entity_id: WEEK, actor_id: 'owner-1', data: { shifts: '4' } },
    ]);
  });

  it('replaces the week and leaves the other weeks as they were', async () => {
    const next = shift('ana', '2026-12-15T08:00:00.000Z', '2026-12-15T15:00:00.000Z');
    await put([next], '2026-12-14');
    await put([MORNING, NIGHT]);
    expect((await put([NIGHT])).body.shifts).toHaveLength(1);
    expect((await put([])).body.shifts).toEqual([]);
    expect((await get('?week=2026-12-14')).body.shifts).toHaveLength(1);
  });

  it('still names somebody who has left', async () => {
    await put([MORNING]);
    h.identity.listStaff.mockResolvedValueOnce(PEOPLE.map((p) => ({ ...p, isActive: p.id !== 'ana' })));
    const res = await get(`?week=${WEEK}`);
    expect(res.body.shifts[0].staff_name).toBe('Ana Núñez');
    h.identity.listStaff.mockResolvedValueOnce([]);
    expect((await get(`?week=${WEEK}`)).body.shifts[0].staff_name).toBe('ana');
  });

  it.each([
    ['a week that starts on Tuesday', [], '2026-12-08'],
    ['a day that does not exist', [], '2026-02-30'],
    ['a shift of the Sunday before', [shift('ana', '2026-12-06T22:59:00Z', '2026-12-07T05:00:00Z')], WEEK],
    ['a shift of the next Monday', [shift('ana', '2026-12-13T23:00:00Z', '2026-12-14T05:00:00Z')], WEEK],
    ['a shift that ends when it starts', [shift('ana', MORNING.starts_at, MORNING.starts_at)], WEEK],
    ['a shift over 16 hours', [shift('ana', '2026-12-08T08:00:00Z', '2026-12-09T00:00:01Z')], WEEK],
    ['a shift without role', [{ ...MORNING, role: ' ' }], WEEK],
    ['an unknown field', [{ ...MORNING, note: 'x' }], WEEK],
    ['too many shifts', Array.from({ length: 301 }, () => ({ ...MORNING, staff_id: null })), WEEK],
  ])('refuses %s', async (_name, shifts, week) => {
    const res = await put(shifts, week);
    expect([res.status, res.body.error.code]).toEqual([400, 'validation_error']);
  });

  it('takes the first and the last instant of the week in Madrid', async () => {
    const first = shift('ana', '2026-12-06T23:00:00.000Z', '2026-12-07T05:00:00.000Z');
    const last = shift('ana', '2026-12-13T22:59:00.000Z', '2026-12-14T05:00:00.000Z');
    expect((await put([first, last])).status).toBe(200);
  });

  it('refuses one person in two places, in the week and next to the weeks around', async () => {
    const overlapping = shift('ana', '2026-12-08T14:59:00Z', '2026-12-08T20:00:00Z');
    expect((await put([MORNING, overlapping])).body.error.code).toBe('shifts_overlap');
    expect((await get(`?week=${WEEK}`)).body.published_at).toBeNull();
    const rightAfter = shift('ana', '2026-12-08T15:00:00Z', '2026-12-08T20:00:00Z');
    expect((await put([MORNING, rightAfter])).status).toBe(200);

    await put([shift('ana', '2026-12-13T20:00:00Z', '2026-12-14T03:00:00Z')]);
    const early = await put([shift('ana', '2026-12-14T02:00:00Z', '2026-12-14T08:00:00Z')], '2026-12-14');
    expect([early.status, early.body.error.code]).toEqual([409, 'shifts_overlap']);
  });

  it('refuses somebody unknown or no longer active', async () => {
    for (const id of ['nobody', 'berta']) {
      const res = await put([{ ...MORNING, staff_id: id }]);
      expect([res.status, res.body.error.code]).toEqual([404, 'not_found']);
    }
  });

  it('refuses a query without a Monday, a call without CSRF token and identity being down', async () => {
    expect((await get('')).status).toBe(400);
    expect((await get('?week=2026-12-09')).status).toBe(400);
    const forged = await request(h.app)
      .put('/api/v1/rota')
      .set('Cookie', await h.ownerCookie())
      .send({ week: WEEK, shifts: [] });
    expect([forged.status, forged.body.error.code]).toEqual([403, 'csrf']);
    h.identity.listStaff.mockRejectedValueOnce(new IdentityUnavailable());
    expect((await get(`?week=${WEEK}`)).status).toBe(503);
  });
});

describe('my rota', () => {
  it('shows only my shifts that have not ended', async () => {
    const past = shift('ana', '2026-12-07T00:00:00.000Z', '2026-12-07T08:00:00.000Z');
    await put([past, MORNING, NIGHT]);
    const res = await own('user-ana', { stf: 'ana', name: 'Ana Núñez' });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'getMeRota');
    expect(res.body).toMatchObject({ shifts: [{ ...MORNING, staff_name: 'Ana Núñez' }], has_calendar: false });
    expect(res.body.shifts).toHaveLength(1);
  });
});

describe('the calendar feed', () => {
  it('gives the shifts of its owner to who has the address, and to nobody else', async () => {
    await put([MORNING, NIGHT]);
    const url = await newCalendar('ana');
    expect(url).toMatch(/^https:\/\/bp\.localhost\/api\/v1\/rota\/calendar\/[\w-]{43}\.ics$/);
    const res = await feed(url);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(res.text).toContain('DTSTART:20261208T080000Z\r\nDTEND:20261208T150000Z\r\nSUMMARY:Turno: Barra\r\n');
    expect(res.text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect((await own('ana')).body.has_calendar).toBe(true);
    const [rows] = await h.db.pool.query<RowDataPacket[]>('SELECT HEX(token_hash) AS hash FROM rota_calendars');
    expect(JSON.stringify(rows)).not.toContain(url.slice(-47, -4));
  });

  it('follows the rota and keeps the last 30 days', async () => {
    await put([MORNING]);
    const url = await newCalendar('ana');
    h.clock.now = new Date('2027-01-07T14:59:00.000Z');
    expect((await feed(url)).text).toContain('BEGIN:VEVENT');
    h.clock.now = new Date('2027-01-07T15:00:00.000Z');
    const empty = await feed(url);
    expect([empty.status, empty.text.includes('BEGIN:VEVENT')]).toEqual([200, false]);
  });

  it('stops the address before when there is a new one', async () => {
    const before = await newCalendar('ana');
    const after = await newCalendar('ana');
    expect([(await feed(before)).status, (await feed(after)).status]).toEqual([404, 200]);
  });

  it.each(['x', 'x.ics', `${'a'.repeat(43)}.ics`, `${'a'.repeat(43)}.txt`])('answers 404 to %s', async (file) => {
    const res = await request(h.app).get(`/api/v1/rota/calendar/${file}`);
    expect(res.status).toBe(404);
    expectMatchesOpenApi(res, 'staffing', 'getRotaCalendarByFile');
  });

  it('escapes the text and breaks long lines without cutting a character', () => {
    const at = new Date('2026-12-08T08:00:00.000Z');
    const role = 'Barra, terraza; ñandú \\ '.repeat(5);
    const text = shiftsCalendar([{ id: 'x', staffId: 'ana', role, startsAt: at, endsAt: at }], at);
    const lines = text.split('\r\n');
    expect(lines.every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
    const escaped = 'Barra\\, terraza\\; ñandú \\\\ '.repeat(5);
    expect(text.replaceAll('\r\n ', '')).toContain(`SUMMARY:Turno: ${escaped}\r\n`);
  });
});
