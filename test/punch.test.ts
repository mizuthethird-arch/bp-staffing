import { expectMatchesOpenApi } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IdentityUnavailable } from '../src/infrastructure/identity-client.js';
import { csrf, CSRF, ORIGIN, outboxOf, PIN, startHarness, type Harness } from './helpers.js';

type Path = 'clock-in' | 'clock-out';

const OPERATION = { 'clock-in': 'postTimeclockClockIn', 'clock-out': 'postTimeclockClockOut' };
const PATHS: Path[] = ['clock-in', 'clock-out'];
const REASON = 'Olvidó fichar';
const MORNING = new Date('2026-12-07T08:00:00.000Z');
const EVENING = new Date('2026-12-07T16:30:00.000Z');

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});
beforeEach(async () => {
  h.identity.checkPin.mockReset();
  h.identity.listStaff.mockReset();
  await h.db.pool.query('DELETE FROM time_entries');
  await h.db.pool.query('DELETE FROM outbox');
  h.clock.now = MORNING;
});
afterAll(() => h.close());

const punch = (path: Path, cookie: string, body: object) =>
  request(h.app).post(`/api/v1/timeclock/${path}`).set('Cookie', cookie).use(csrf).send(body);
const punchSelf = async (path: Path, sub = 'marta') => punch(path, await h.staffCookie(sub), { pin: PIN });
const punchFor = async (path: Path, staffId: string, reason = REASON) =>
  punch(path, await h.ownerCookie(), { staff_id: staffId, reason });

async function rows(): Promise<RowDataPacket[]> {
  const [found] = await h.db.pool.query<RowDataPacket[]>('SELECT * FROM time_entries ORDER BY created_at, id');
  return found;
}

const punches = async () => (await outboxOf(h.db, 'timeclock.punched')).map((event) => event.data);
const audits = async () => (await outboxOf(h.db, 'audit.entry')).map((event) => event.data);

function expectRefusal(res: Response, path: Path, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(res.body.error.code).toBe(code);
  expectMatchesOpenApi(res, 'staffing', OPERATION[path]);
}

/** The state before a punch: nobody clocked in for a clock-in, marta clocked in for a clock-out. */
async function prepare(path: Path): Promise<() => Promise<void>> {
  if (path === 'clock-out') await punchSelf('clock-in');
  h.identity.checkPin.mockClear();
  const rowsBefore = await rows();
  const punchesBefore = await punches();
  return async () => {
    expect(await rows()).toEqual(rowsBefore);
    expect(await punches()).toEqual(punchesBefore);
    expect(await audits()).toEqual([]);
  };
}

describe('the PIN of the own punch', () => {
  it('is checked for the signed-in staff member, not for the user of the token', async () => {
    const res = await punch('clock-in', await h.staffCookie('user-9', { stf: 'marta' }), { pin: PIN });
    expect(res.status).toBe(201);
    expect(h.identity.checkPin.mock.calls).toEqual([['marta', PIN]]);
    expect(res.body).toMatchObject({ staff_id: 'marta', staff_name: 'Marta Ríos' });
    expect(res.text).not.toContain(PIN);
  });

  it('gives method pin without a device on a password session', async () => {
    const cookie = await h.staffCookie('marta', { amr: 'password', dev: 'tablet-1' });
    const res = await punch('clock-in', cookie, { pin: PIN });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ method: 'pin', device_id: null, edited_by: null, edited_by_name: null });
  });

  it('gives method pin with the device on a PIN session', async () => {
    const cookie = await h.staffCookie('marta', { amr: 'pin', dev: 'tablet-1' });
    const res = await punch('clock-in', cookie, { pin: PIN });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ method: 'pin', device_id: 'tablet-1' });
  });

  it('writes no audit entry, since nobody changed the record of somebody else', async () => {
    await punchSelf('clock-in');
    await punchSelf('clock-out');
    expect(await audits()).toEqual([]);
  });
});

describe.each(PATHS)('POST /timeclock/%s refused by the PIN', (path) => {
  it('answers 401 wrong_pin with the attempts left and writes nothing', async () => {
    const expectNothingWritten = await prepare(path);
    h.identity.checkPin.mockResolvedValue({ result: 'wrong_pin', attemptsLeft: 3, lockedUntil: null });
    const res = await punchSelf(path);
    expectRefusal(res, path, 401, 'wrong_pin');
    expect(res.body.error.attempts_left).toBe(3);
    expect(res.text).not.toContain(PIN);
    await expectNothingWritten();
  });

  it('answers 423 locked with the end of the lock and writes nothing', async () => {
    const expectNothingWritten = await prepare(path);
    const lockedUntil = '2026-12-07T08:15:00.000Z';
    h.identity.checkPin.mockResolvedValue({ result: 'locked', attemptsLeft: null, lockedUntil });
    const res = await punchSelf(path);
    expectRefusal(res, path, 423, 'locked');
    expect(res.body.error.locked_until).toBe(lockedUntil);
    await expectNothingWritten();
  });

  it('answers 409 pin_not_set to a person without a PIN and writes nothing', async () => {
    const expectNothingWritten = await prepare(path);
    h.identity.checkPin.mockResolvedValue({ result: 'no_pin', attemptsLeft: null, lockedUntil: null });
    expectRefusal(await punchSelf(path), path, 409, 'pin_not_set');
    await expectNothingWritten();
  });

  it('answers 404 not_found to a person identity does not know and writes nothing', async () => {
    const expectNothingWritten = await prepare(path);
    h.identity.checkPin.mockResolvedValue(null);
    expectRefusal(await punchSelf(path), path, 404, 'not_found');
    await expectNothingWritten();
  });

  it.each(['checkPin', 'listStaff'] as const)(
    'answers 503 with Retry-After when %s cannot ask identity, and writes nothing',
    async (method) => {
      const expectNothingWritten = await prepare(path);
      h.identity[method].mockRejectedValue(new IdentityUnavailable('down'));
      const res = await punchSelf(path);
      expectRefusal(res, path, 503, 'identity_unavailable');
      expect(res.headers['retry-after']).toMatch(/^\d+$/);
      await expectNothingWritten();
    },
  );
});

describe('the order of the checks', () => {
  it('says the PIN is wrong before it says if the person is clocked in', async () => {
    await punchSelf('clock-in');
    h.identity.checkPin.mockResolvedValue({ result: 'wrong_pin', attemptsLeft: 4, lockedUntil: null });
    expectRefusal(await punchSelf('clock-in'), 'clock-in', 401, 'wrong_pin');
  });
});

describe('two clock-ins at the same time', () => {
  it('opens one entry and answers 409 to the other', async () => {
    const answers = await Promise.all([punchSelf('clock-in'), punchSelf('clock-in')]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(answers.find((res) => res.status === 409)?.body.error.code).toBe('already_clocked_in');
    expect(await rows()).toHaveLength(1);
    expect(await punches()).toHaveLength(1);
  });
});

describe('POST /timeclock/clock-in for somebody else', () => {
  it('opens an entry at the server time with the editor and the reason, without a PIN', async () => {
    const res = await punchFor('clock-in', 'marta');
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'staffing', OPERATION['clock-in']);
    expect(res.body).toMatchObject({
      staff_id: 'marta',
      staff_name: 'Marta Ríos',
      clock_in_at: MORNING.toISOString(),
      clock_out_at: null,
      method: 'owner',
      edited_by: 'owner-1',
      edited_by_name: 'Olga Vega',
      edit_reason: REASON,
      corrects_id: null,
      superseded: false,
    });
    expect(h.identity.checkPin).not.toHaveBeenCalled();
    expect(await punches()).toEqual([{ staff_id: 'marta', kind: 'in', at: MORNING.toISOString() }]);
  });

  it('answers 409 already_clocked_in when the person is clocked in', async () => {
    await punchSelf('clock-in');
    expectRefusal(await punchFor('clock-in', 'marta'), 'clock-in', 409, 'already_clocked_in');
    expect(await rows()).toHaveLength(1);
    expect(await punches()).toHaveLength(1);
    expect(await audits()).toEqual([]);
  });

  it('lets the person clock out alone afterwards', async () => {
    await punchFor('clock-in', 'marta');
    h.clock.now = EVENING;
    const res = await punchSelf('clock-out');
    expect(res.status).toBe(200);
    expect(res.body.clock_out_at).toBe(EVENING.toISOString());
  });
});

describe('POST /timeclock/clock-out for somebody else', () => {
  it('writes a corrected copy at the server time and leaves the original open and superseded', async () => {
    const opened = await punchSelf('clock-in');
    h.clock.now = EVENING;
    const res = await punchFor('clock-out', 'marta');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', OPERATION['clock-out']);
    expect(res.body).toMatchObject({
      staff_id: 'marta',
      staff_name: 'Marta Ríos',
      clock_in_at: MORNING.toISOString(),
      clock_out_at: EVENING.toISOString(),
      method: 'owner',
      edited_by: 'owner-1',
      edited_by_name: 'Olga Vega',
      edit_reason: REASON,
      corrects_id: opened.body.id,
      superseded: false,
    });

    const all = await rows();
    expect(all).toHaveLength(2);
    expect(all.find((row) => row['id'] === opened.body.id)).toMatchObject({
      clock_in_at: MORNING,
      clock_out_at: null,
      superseded_at: EVENING,
      method: 'pin',
      edited_by: null,
      edit_reason: null,
    });
    expect(await punches()).toEqual([
      { staff_id: 'marta', kind: 'in', at: MORNING.toISOString() },
      { staff_id: 'marta', kind: 'out', at: EVENING.toISOString() },
    ]);
  });

  it('answers 409 not_clocked_in when the person is not clocked in', async () => {
    expectRefusal(await punchFor('clock-out', 'marta'), 'clock-out', 409, 'not_clocked_in');
    expect(await rows()).toEqual([]);
    expect(await punches()).toEqual([]);
    expect(await audits()).toEqual([]);
  });

  it('lets the person clock in again afterwards', async () => {
    await punchSelf('clock-in');
    h.clock.now = EVENING;
    await punchFor('clock-out', 'marta');
    expect((await punchSelf('clock-in')).status).toBe(201);
  });
});

describe.each(PATHS)('POST /timeclock/%s for somebody else', (path) => {
  it('writes an audit entry with the actor, the reason and the request id', async () => {
    await prepare(path);
    const requestId = '3f0c1c3e-5b1f-4c52-9d55-0d1f6d1c7a10';
    const res = await punch(path, await h.ownerCookie(), { staff_id: 'marta', reason: REASON }).set(
      'X-Request-Id',
      requestId,
    );
    expect(res.status).toBeLessThan(300);
    expect(await audits()).toEqual([
      expect.objectContaining({
        actor_kind: 'staff',
        actor_id: 'owner-1',
        entity: 'time_entry',
        entity_id: res.body.id,
        data: expect.objectContaining({ staff_id: 'marta', reason: REASON }),
        request_id: requestId,
      }),
    ]);
  });

  it('names the staff member of the token as the editor', async () => {
    await prepare(path);
    const cookie = await h.staffCookie('user-7', {
      stf: 'pablo',
      permissions: ['timeclock.self', 'schedule.manage'],
    });
    const res = await punch(path, cookie, { staff_id: 'marta', reason: REASON });
    expect(res.body).toMatchObject({ edited_by: 'pablo', edited_by_name: 'Pablo Soto' });
  });

  it.each(['marta', 'pablo'])('answers 403 without schedule.manage, also for oneself: %s', async (sub) => {
    const expectNothingWritten = await prepare(path);
    const res = await punch(path, await h.staffCookie(sub), { staff_id: 'marta', reason: REASON });
    expectRefusal(res, path, 403, 'forbidden');
    await expectNothingWritten();
  });

  it.each([
    ['unknown', 'nobody'],
    ['inactive', 'berta'],
  ])('answers 404 for an %s person and writes nothing', async (_name, staffId) => {
    const expectNothingWritten = await prepare(path);
    expectRefusal(await punchFor(path, staffId), path, 404, 'not_found');
    await expectNothingWritten();
  });

  it('answers 503 with Retry-After when identity cannot be asked, and writes nothing', async () => {
    const expectNothingWritten = await prepare(path);
    h.identity.listStaff.mockRejectedValue(new IdentityUnavailable('down'));
    const res = await punchFor(path, 'marta');
    expectRefusal(res, path, 503, 'identity_unavailable');
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    await expectNothingWritten();
  });

  it.each([3, 500])('takes a reason of %i characters', async (length) => {
    await prepare(path);
    const reason = 'x'.repeat(length);
    const res = await punchFor(path, 'marta', reason);
    expect(res.status).toBeLessThan(300);
    expect(res.body.edit_reason).toBe(reason);
  });
});

describe.each(PATHS)('POST /timeclock/%s with a bad body', (path) => {
  it.each<[string, object]>([
    ['an empty body', {}],
    ['a PIN and a person', { pin: PIN, staff_id: 'marta' }],
    ['a PIN, a person and a reason', { pin: PIN, staff_id: 'marta', reason: REASON }],
    ['a PIN and a reason', { pin: PIN, reason: REASON }],
    ['a person without a reason', { staff_id: 'marta' }],
    ['a reason without a person', { reason: REASON }],
    ['an empty person', { staff_id: '', reason: REASON }],
    ['a blank reason', { staff_id: 'marta', reason: '     ' }],
    ['a reason of 2 characters', { staff_id: 'marta', reason: 'no' }],
    ['a reason longer than 500', { staff_id: 'marta', reason: 'x'.repeat(501) }],
    ['a PIN of 3 digits', { pin: '482' }],
    ['a PIN of 9 digits', { pin: '482648264' }],
    ['a PIN with letters', { pin: '48a6' }],
    ['a PIN that is a number', { pin: 4826 }],
    ['an unknown field with the PIN', { pin: PIN, clock_in_at: '2026-12-07T07:00:00.000Z' }],
    ['an unknown field with the person', { staff_id: 'marta', reason: REASON, method: 'pin' }],
  ])('answers 400 for %s without asking for the PIN', async (_name, body) => {
    const expectNothingWritten = await prepare(path);
    expectRefusal(await punch(path, await h.ownerCookie(), body), path, 400, 'validation_error');
    expect(h.identity.checkPin).not.toHaveBeenCalled();
    await expectNothingWritten();
  });
});

describe('CSRF', () => {
  const CSRF_COOKIE = `__Host-bp_csrf=${CSRF}`;
  const attacks: [string, { origin?: string; token?: string; withoutCookie?: boolean }][] = [
    ['no header', { origin: ORIGIN }],
    ['another token in the header', { origin: ORIGIN, token: 'other' }],
    ['no cookie', { origin: ORIGIN, token: CSRF, withoutCookie: true }],
    ['an empty header and no cookie', { origin: ORIGIN, token: '', withoutCookie: true }],
    ['another origin', { origin: 'https://evil.test', token: CSRF }],
    ['no origin', { token: CSRF }],
  ];

  const headersOf = (cookie: string, attack: (typeof attacks)[number][1]): Record<string, string> => ({
    cookie: attack.withoutCookie ? cookie.replace(`; ${CSRF_COOKIE}`, '') : cookie,
    ...(attack.origin === undefined ? {} : { origin: attack.origin }),
    ...(attack.token === undefined ? {} : { 'x-csrf-token': attack.token }),
  });

  describe.each(PATHS)('POST /timeclock/%s', (path) => {
    it.each(attacks)('answers 403 csrf with %s and writes nothing', async (_name, attack) => {
      const expectNothingWritten = await prepare(path);
      const res = await request(h.app)
        .post(`/api/v1/timeclock/${path}`)
        .set(headersOf(await h.staffCookie('marta'), attack))
        .send({ pin: PIN });
      expectRefusal(res, path, 403, 'csrf');
      expect(h.identity.checkPin).not.toHaveBeenCalled();
      await expectNothingWritten();
    });
  });

  it.each(attacks)('PATCH answers 403 csrf with %s and writes nothing', async (_name, attack) => {
    const opened = await punchSelf('clock-in');
    h.clock.now = EVENING;
    const before = await rows();
    const res = await request(h.app)
      .patch(`/api/v1/timeclock/entries/${String(opened.body.id)}`)
      .set(headersOf(await h.ownerCookie(), attack))
      .send({ clock_out_at: '2026-12-07T16:00:00.000Z', reason: REASON });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
    expectMatchesOpenApi(res, 'staffing', 'patchTimeclockEntriesById');
    expect(await rows()).toEqual(before);
    expect(await audits()).toEqual([]);
  });
});
