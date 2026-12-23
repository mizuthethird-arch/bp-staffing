import { checkPermissionMatrix, permissionCases, routesMissingFromContract } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrf, outboxOf, PIN, startHarness, type Harness } from './helpers.js';

let h: Harness;
let entryId = '';

beforeAll(async () => {
  h = await startHarness();
  h.clock.now = new Date('2026-09-10T07:00:00.000Z');
  const opened = await request(h.app)
    .post('/api/v1/timeclock/clock-in')
    .set('Cookie', await h.staffCookie('marta'))
    .use(csrf)
    .send({ pin: PIN });
  entryId = String(opened.body.id);
  h.clock.now = new Date('2026-09-10T15:00:00.000Z');
  await request(h.app)
    .post('/api/v1/timeclock/clock-out')
    .set('Cookie', await h.staffCookie('marta'))
    .use(csrf)
    .send({ pin: PIN });
});
afterAll(() => h.close());

describe('permission matrix generated from staffing.yaml', () => {
  it('covers the time clock, the rota and the tips', () => {
    const routes = new Set(permissionCases('staffing').map((c) => `${c.method} ${c.url}`));
    expect([...routes].sort()).toEqual([
      'GET /api/v1/me/rota',
      'GET /api/v1/me/tips',
      'GET /api/v1/rota',
      'GET /api/v1/timeclock/entries',
      'GET /api/v1/tips/pools',
      'PATCH /api/v1/timeclock/entries/x',
      'PATCH /api/v1/tips/pools/x',
      'POST /api/v1/me/rota/calendar',
      'POST /api/v1/timeclock/clock-in',
      'POST /api/v1/timeclock/clock-out',
      'POST /api/v1/tips/pools',
      'POST /api/v1/tips/pools/x/close',
      'PUT /api/v1/rota',
    ]);
  });

  it('refuses every caller the contract does not allow', async () => {
    expect(await checkPermissionMatrix(h.app, 'staffing', h.jwks)).toEqual([]);
  });

  it('registers no route the contract does not declare, besides the service-kit health routes that ops.yaml declares', () => {
    const health = ['GET /healthz', 'GET /api/health-check', 'GET /readyz'];
    expect(routesMissingFromContract(h.app, 'staffing').filter((route) => !health.includes(route))).toEqual([]);
  });
});

describe('who sees the entries', () => {
  it('answers 403 when a staff member asks for the entries of someone else', async () => {
    const res = await request(h.app)
      .get('/api/v1/timeclock/entries?month=2026-09&staff_id=marta')
      .set('Cookie', await h.staffCookie('pablo'));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
  });

  it('lets a staff member ask for their own entries by id', async () => {
    const res = await request(h.app)
      .get('/api/v1/timeclock/entries?month=2026-09&staff_id=marta')
      .set('Cookie', await h.staffCookie('marta'));
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
  });

  it('gives another staff member none of them, also in the export', async () => {
    const res = await request(h.app)
      .get('/api/v1/timeclock/entries?month=2026-09&format=csv')
      .set('Cookie', await h.staffCookie('pablo'));
    expect(res.text).not.toContain('marta');
    expect(res.text).not.toContain('Marta Ríos');
  });

  it('refuses a correction from staff without schedule.manage', async () => {
    const res = await request(h.app)
      .patch(`/api/v1/timeclock/entries/${entryId}`)
      .set('Cookie', await h.staffCookie('marta'))
      .use(csrf)
      .send({ clock_out_at: '2026-09-10T16:00:00.000Z', reason: 'Me quedé más' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
  });
});

describe('audit of corrections', () => {
  it('writes an audit.entry with the editor, the reason and both versions in the same change', async () => {
    h.clock.now = new Date('2026-09-11T09:00:00.000Z');
    const res = await request(h.app)
      .patch(`/api/v1/timeclock/entries/${entryId}`)
      .set('Cookie', await h.ownerCookie())
      .use(csrf)
      .send({ clock_out_at: '2026-09-10T16:00:00.000Z', reason: 'Cerró caja tarde' });
    expect(res.status).toBe(200);
    const audits = await outboxOf(h.db, 'audit.entry');
    expect(audits.map((event) => event.data)).toEqual([
      {
        actor_kind: 'staff',
        actor_id: 'owner-1',
        action: 'timeclock.corrected',
        entity: 'time_entry',
        entity_id: res.body.id,
        data: {
          corrects_id: entryId,
          staff_id: 'marta',
          reason: 'Cerró caja tarde',
          before_clock_in_at: '2026-09-10T07:00:00.000Z',
          before_clock_out_at: '2026-09-10T15:00:00.000Z',
          clock_in_at: '2026-09-10T07:00:00.000Z',
          clock_out_at: '2026-09-10T16:00:00.000Z',
        },
        ip_hash: null,
        request_id: expect.any(String),
      },
    ]);
  });

  it('writes no audit entry for a refused correction', async () => {
    const before = (await outboxOf(h.db, 'audit.entry')).length;
    await request(h.app)
      .patch(`/api/v1/timeclock/entries/${entryId}`)
      .set('Cookie', await h.ownerCookie())
      .use(csrf)
      .send({ clock_out_at: '2026-09-10T17:00:00.000Z', reason: 'Otra vez' });
    expect(await outboxOf(h.db, 'audit.entry')).toHaveLength(before);
  });
});
