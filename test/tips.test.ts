import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityUnavailable } from '../src/infrastructure/identity-client.js';
import { csrf, outboxOf, startHarness, type Harness } from './helpers.js';

const WEEK = { period_start: '2026-11-30', period_end: '2026-12-06' };
let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());
beforeEach(async () => {
  h.clock.now = new Date('2026-12-07T08:00:00.000Z');
  for (const table of ['tip_allocations', 'tip_pool_days', 'tip_pools', 'time_entries', 'outbox']) {
    await h.db.pool.query(`DELETE FROM ${table}`);
  }
});

const call = async (method: 'post' | 'patch', path: string, body: object = {}) => {
  const url = `/api/v1/tips/pools${path}`;
  const req = method === 'post' ? request(h.app).post(url) : request(h.app).patch(url);
  return req
    .set('Cookie', await h.ownerCookie())
    .use(csrf)
    .send(body);
};
const open = (body: object = {}) => call('post', '', { ...WEEK, total_cents: 10_000, rule: 'hours', ...body });
const list = async () =>
  request(h.app)
    .get('/api/v1/tips/pools')
    .set('Cookie', await h.ownerCookie());
const ownTips = async (sub: string) =>
  request(h.app)
    .get('/api/v1/me/tips')
    .set('Cookie', await h.staffCookie(sub));

async function worked(staffId: string, from: string, to: string | null, superseded = false): Promise<void> {
  await h.db.pool.query(
    `INSERT INTO time_entries (id, staff_id, clock_in_at, clock_out_at, method, superseded_at, created_at)
     VALUES (?, ?, ?, ?, 'pin', ?, NOW(3))`,
    [randomUUID(), staffId, new Date(from), to && new Date(to), superseded ? new Date() : null],
  );
}
const anaTwoHours = () => worked('ana', '2026-12-01T10:00:00Z', '2026-12-01T12:00:00Z');
const luisOneHour = () => worked('luis', '2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z');

describe('opening a tip pool', () => {
  it('shows the split it would have now', async () => {
    await anaTwoHours();
    await luisOneHour();
    const res = await open();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'staffing', 'postTipsPools');
    expect(res.body).toMatchObject({
      ...WEEK,
      total_cents: 10_000,
      rule: 'hours',
      closed_at: null,
      closed_by_name: null,
      shares: [
        { staff_id: 'ana', staff_name: 'Ana Núñez', hours: 2, amount_cents: 6667 },
        { staff_id: 'luis', staff_name: 'Luis Gil', hours: 1, amount_cents: 3333 },
      ],
    });
  });

  it('counts the days of Madrid, a corrected entry once, and names who is unknown by id', async () => {
    await worked('ana', '2026-11-29T22:59:00Z', '2026-11-30T05:00:00Z');
    await worked('ana', '2026-11-29T23:00:00Z', '2026-11-30T00:00:00Z');
    await worked('ana', '2026-12-06T22:59:00Z', '2026-12-07T00:59:00Z');
    await worked('ana', '2026-12-06T23:00:00Z', '2026-12-07T05:00:00Z');
    await worked('ana', '2026-12-03T08:00:00Z', '2026-12-03T20:00:00Z', true);
    await worked('ghost', '2026-12-03T08:00:00Z', '2026-12-03T09:00:00Z');
    expect((await open()).body.shares).toMatchObject([
      { staff_id: 'ana', hours: 3 },
      { staff_id: 'ghost', staff_name: 'ghost', hours: 1 },
    ]);
  });

  it.each([
    ['a period that ends before it starts', { period_start: '2026-12-07' }],
    ['more than 31 days', { period_start: '2026-11-05' }],
    ['a period of centuries', { period_start: '1000-01-01' }],
    ['no money', { total_cents: 0 }],
    ['cents with decimals', { total_cents: 10.5 }],
    ['too much money', { total_cents: 10_000_001 }],
    ['an unknown rule', { rule: 'points' }],
    ['an unknown field', { note: 'x' }],
  ])('refuses %s', async (_name, change) => {
    const res = await open(change);
    expect([res.status, res.body.error.code]).toEqual([400, 'validation_error']);
  });

  it('takes 31 days, and refuses a day another pool has', async () => {
    expect((await open({ period_start: '2026-11-06' })).status).toBe(201);
    const res = await open({ period_start: '2026-12-06', period_end: '2026-12-06' });
    expect([res.status, res.body.error.code]).toEqual([409, 'period_overlaps']);
    expect((await open({ period_start: '2026-12-07', period_end: '2026-12-07' })).status).toBe(201);
    const res2 = await list();
    expectMatchesOpenApi(res2, 'staffing', 'getTipsPools');
    expect(res2.body.items.map((pool: { period_start: string }) => pool.period_start)).toEqual([
      '2026-12-07',
      '2026-11-06',
    ]);
  });

  it('opens one of two pools sent at once for the same days', async () => {
    const answers = await Promise.all([open(), open()]);
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
  });
});

describe('changing an open pool', () => {
  it('changes the total, the rule or both', async () => {
    await anaTwoHours();
    await luisOneHour();
    const { id } = (await open()).body as { id: string };
    const equal = await call('patch', `/${id}`, { rule: 'equal' });
    expectMatchesOpenApi(equal, 'staffing', 'patchTipsPoolsById');
    expect(equal.body).toMatchObject({ total_cents: 10_000, shares: [{ amount_cents: 5000 }, { amount_cents: 5000 }] });
    const total = await call('patch', `/${id}`, { total_cents: 300 });
    expect(total.body).toMatchObject({ rule: 'equal', shares: [{ amount_cents: 150 }, { amount_cents: 150 }] });
  });

  it('refuses an empty change and a pool that does not exist', async () => {
    const { id } = (await open()).body as { id: string };
    expect((await call('patch', `/${id}`)).status).toBe(400);
    expect((await call('patch', '/nope', { total_cents: 1 })).status).toBe(404);
  });
});

describe('closing a pool', () => {
  it('fixes the shares, records it and shows each person theirs', async () => {
    await anaTwoHours();
    await luisOneHour();
    const { id } = (await open()).body as { id: string };
    const res = await call('post', `/${id}/close`);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'staffing', 'postTipsPoolsByIdClose');
    expect(res.body).toMatchObject({ closed_at: '2026-12-07T08:00:00.000Z', closed_by_name: 'Olga Vega' });

    await worked('pablo', '2026-12-03T08:00:00Z', '2026-12-03T20:00:00Z');
    expect((await list()).body.items).toEqual([res.body]);

    const own = await ownTips('luis');
    expectMatchesOpenApi(own, 'staffing', 'getMeTips');
    expect(own.body.items).toEqual([{ ...WEEK, hours: 1, amount_cents: 3333 }]);
    expect((await ownTips('pablo')).body.items).toEqual([]);
    expect((await outboxOf(h.db, 'audit.entry')).map(({ data }) => data)).toMatchObject([
      { action: 'tips.closed', entity_id: id, actor_id: 'owner-1', data: { total_cents: '10000', rule: 'hours' } },
    ]);

    for (const [method, path] of [
      ['patch', `/${id}`],
      ['post', `/${id}/close`],
    ] as const) {
      const again = await call(method, path, method === 'patch' ? { total_cents: 1 } : {});
      expect([again.status, again.body.error.code]).toEqual([409, 'pool_closed']);
    }
  });

  it('waits until the period is over in Madrid', async () => {
    await anaTwoHours();
    const { id } = (await open()).body as { id: string };
    h.clock.now = new Date('2026-12-06T22:59:59.000Z');
    expect((await call('post', `/${id}/close`)).body.error.code).toBe('period_not_over');
    h.clock.now = new Date('2026-12-06T23:00:00.000Z');
    expect((await call('post', `/${id}/close`)).status).toBe(200);
  });

  it('refuses while somebody has not clocked out, and when nobody worked', async () => {
    const { id } = (await open()).body as { id: string };
    expect((await call('post', `/${id}/close`)).body.error.code).toBe('no_hours');
    await anaTwoHours();
    await worked('luis', '2026-12-06T20:00:00Z', null);
    const res = await call('post', `/${id}/close`);
    expect([res.status, res.body.error.code]).toEqual([409, 'open_entries']);
    expect((await call('post', '/nope/close')).status).toBe(404);
  });

  it('closes once when two people close it together', async () => {
    await anaTwoHours();
    const { id } = (await open()).body as { id: string };
    const answers = await Promise.all([call('post', `/${id}/close`), call('post', `/${id}/close`)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  });
});

describe('when something fails', () => {
  it('answers 503 while identity is down, and 500 when the database fails', async () => {
    h.identity.listStaff.mockRejectedValueOnce(new IdentityUnavailable());
    expect((await list()).status).toBe(503);
    const connection = vi.spyOn(h.db.pool, 'getConnection').mockRejectedValueOnce(new Error('down'));
    expect((await open()).status).toBe(500);
    connection.mockRestore();
  });

  it('refuses a call without the CSRF token', async () => {
    const res = await request(h.app)
      .post('/api/v1/tips/pools')
      .set('Cookie', await h.ownerCookie())
      .send({});
    expect([res.status, res.body.error.code]).toEqual([403, 'csrf']);
  });
});
