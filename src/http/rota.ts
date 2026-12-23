import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { RotaService, RotaWeek } from '../application/rota.js';
import { isMonday, type Shift } from '../domain/rota.js';
import type { Names } from '../domain/record.js';
import type { IdentityClient, StaffPerson } from '../infrastructure/identity-client.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { staffFrom } from './session.js';
import { namesOf, withIdentity } from './with-identity.js';

export interface RotaRoutesDeps {
  auth: ReturnType<typeof createAuth>;
  rota: RotaService;
  identity: IdentityClient;
  csrf: CsrfOptions;
  staffCookie: string;
  /** Public address of the panel, which the calendar feed starts with. */
  panelUrl: string;
}

const MANAGE = 'schedule.manage';
const SELF = 'timeclock.self';

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const weekSchema = z.iso.date().refine(isMonday);

const rotaBody = z.strictObject({
  week: weekSchema,
  shifts: z
    .array(
      z
        .strictObject({
          staff_id: z.string().min(1).max(36).nullable(),
          role: z.string().trim().min(1).max(40),
          starts_at: instant,
          ends_at: instant,
        })
        .transform((shift) => ({
          staffId: shift.staff_id,
          role: shift.role,
          startsAt: shift.starts_at,
          endsAt: shift.ends_at,
        })),
    )
    .max(300),
});

function toShiftJson(shift: Shift, names: Names) {
  return {
    id: shift.id,
    staff_id: shift.staffId,
    staff_name: shift.staffId && (names.get(shift.staffId) ?? shift.staffId),
    role: shift.role,
    starts_at: shift.startsAt.toISOString(),
    ends_at: shift.endsAt.toISOString(),
  };
}

function toRotaJson(rota: RotaWeek, people: StaffPerson[]) {
  const names = namesOf(people);
  return {
    week: rota.week,
    published_at: rota.publishedAt?.toISOString() ?? null,
    shifts: rota.shifts.map((shift) => toShiftJson(shift, names)),
    people: people.filter(({ isActive }) => isActive).map(({ id, name }) => ({ id, name })),
  };
}

/** The rota of the bar for who has schedule.manage, and for each person their shifts and calendar feed. */
export function registerRota(app: Express, deps: RotaRoutesDeps): void {
  const { auth, rota, identity } = deps;
  const csrf = requireCsrf(deps.csrf);
  const callerOf = (req: Request, res: Response) =>
    staffFrom(req, deps.staffCookie, (res.locals.staff as { userId: string }).userId);

  app.get(
    '/api/v1/rota',
    auth.requireStaff(MANAGE),
    withIdentity(async (req, res) => {
      const week = weekSchema.safeParse(req.query['week']);
      if (!week.success) throw new AppError('validation_error', 'Give the Monday of a week');
      res.setHeader('Cache-Control', 'no-store');
      res.json(toRotaJson(await rota.read(week.data), await identity.listStaff()));
    }),
  );

  app.put(
    '/api/v1/rota',
    auth.requireStaff(MANAGE),
    csrf,
    withIdentity(async (req, res) => {
      const body = rotaBody.safeParse(req.body);
      if (!body.success) throw new AppError('validation_error', 'Invalid week or shift');
      const people = await identity.listStaff();
      const activeIds = new Set(people.filter(({ isActive }) => isActive).map(({ id }) => id));
      if (body.data.shifts.some(({ staffId }) => staffId !== null && !activeIds.has(staffId))) {
        throw new AppError('not_found', 'Person not found');
      }
      const editor = { staffId: callerOf(req, res).staffId, requestId: String(res.locals.requestId) };
      const result = await rota.publish(body.data.week, body.data.shifts, editor);
      if (result.ok) res.json(toRotaJson(result.rota, people));
      else if (result.code === 'shifts_overlap') refuse(res, 409, result.code, 'Two shifts at once');
      else throw new AppError('validation_error', 'A shift does not fit the week');
    }),
  );

  app.get('/api/v1/me/rota', auth.requireStaff(SELF), async (req, res) => {
    const { staffId, name } = callerOf(req, res);
    const own = await rota.readOwn(staffId);
    const names: Names = new Map([[staffId, name]]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ shifts: own.shifts.map((shift) => toShiftJson(shift, names)), has_calendar: own.hasCalendar });
  });

  app.post('/api/v1/me/rota/calendar', auth.requireStaff(SELF), csrf, async (req, res) => {
    const token = await rota.createCalendar(callerOf(req, res).staffId);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ url: new URL(`/api/v1/rota/calendar/${token}.ics`, deps.panelUrl).href });
  });

  app.get('/api/v1/rota/calendar/:file', async (req, res) => {
    const token = /^([\w-]{43})\.ics$/.exec(String(req.params.file))?.[1];
    const calendar = token === undefined ? null : await rota.calendar(token);
    if (calendar === null) throw new AppError('not_found', 'Calendar not found');
    res.setHeader('Cache-Control', 'private, no-store');
    res.type('text/calendar; charset=utf-8').send(calendar);
  });
}
