import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { Edit, Punch, Result, Timeclock } from '../application/timeclock.js';
import { toCsv } from '../domain/csv.js';
import { madridMonth } from '../domain/madrid-time.js';
import { textPdf } from '../domain/pdf.js';
import { RECORD_HEADER, recordRow, type Names } from '../domain/record.js';
import type { TimeEntry } from '../domain/time-entry.js';
import { IdentityUnavailable, type IdentityClient, type StaffPerson } from '../infrastructure/identity-client.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { punchFrom } from './session.js';

type Staff = { userId: string; permissions: string[] };

export interface TimeclockRoutesDeps {
  auth: ReturnType<typeof createAuth>;
  timeclock: Timeclock;
  identity: IdentityClient;
  csrf: CsrfOptions;
  /** Name of the staff access cookie. */
  staffCookie: string;
}

const MANAGE = 'schedule.manage';
const RETRY_AFTER_SECONDS = '5';

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const reason = z.string().trim().min(3).max(500);

const punchBody = z.union([
  z.strictObject({ pin: z.string().regex(/^\d{4,8}$/) }),
  z.strictObject({ staff_id: z.string().min(1).max(36), reason }),
]);

const correctionBody = z
  .strictObject({ clock_in_at: instant.optional(), clock_out_at: instant.optional(), reason })
  .refine(
    (body) => body.clock_in_at !== undefined || body.clock_out_at !== undefined,
    'Give clock_in_at or clock_out_at',
  );

const listQuery = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  staff_id: z.string().min(1).max(36).optional(),
  format: z.enum(['json', 'csv', 'pdf']).default('json'),
});

const STATUS: Record<Exclude<Result, { ok: true }>['code'], number> = {
  already_clocked_in: 409,
  not_clocked_in: 409,
  entry_superseded: 409,
  not_found: 404,
  validation_error: 400,
};

const namesOf = (people: StaffPerson[]): Names => new Map(people.map(({ id, name }) => [id, name]));

/** The API shape of an entry. */
export function toJson(entry: TimeEntry, names: Names) {
  return {
    id: entry.id,
    staff_id: entry.staffId,
    staff_name: names.get(entry.staffId) ?? entry.staffId,
    clock_in_at: entry.clockInAt.toISOString(),
    clock_out_at: entry.clockOutAt?.toISOString() ?? null,
    device_id: entry.deviceId,
    method: entry.method,
    edited_by: entry.editedBy,
    edited_by_name: entry.editedBy && (names.get(entry.editedBy) ?? entry.editedBy),
    edit_reason: entry.editReason,
    corrects_id: entry.correctsId,
    superseded: entry.supersededAt !== null,
  };
}

function send(res: Response, result: Result, names: Names, okStatus = 200): void {
  if (result.ok) res.status(okStatus).json(toJson(result.entry, names));
  else refuse(res, STATUS[result.code], result.code, result.message);
}

/** Runs a handler and answers 503 when identity cannot be asked. */
function withIdentity(handler: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      await handler(req, res);
    } catch (error) {
      if (!(error instanceof IdentityUnavailable)) throw error;
      res.setHeader('Retry-After', RETRY_AFTER_SECONDS);
      refuse(res, 503, 'identity_unavailable', 'Try again in a moment');
    }
  };
}

/** The /timeclock routes. A punch needs timeclock.self and the own PIN, or schedule.manage and a reason for somebody else. */
export function registerTimeclock(app: Express, deps: TimeclockRoutesDeps): void {
  const { auth, timeclock, identity, staffCookie } = deps;
  const csrf = requireCsrf(deps.csrf);
  const staffOf = (res: Response) => res.locals.staff as Staff;
  const callerOf = (req: Request, res: Response) => punchFrom(req, staffCookie, staffOf(res).userId);

  /** True when the PIN is right; otherwise it has answered why not. */
  async function pinIsRight(res: Response, staffId: string, pin: string): Promise<boolean> {
    const check = await identity.checkPin(staffId, pin);
    if (check?.result === 'ok') return true;
    if (!check) {
      refuse(res, 404, 'not_found', 'Person not found');
    } else if (check.result === 'wrong_pin') {
      const error = { code: 'wrong_pin', message: 'Wrong PIN', attempts_left: check.attemptsLeft };
      res.status(401).json({ error });
    } else if (check.result === 'locked') {
      res.status(423).json({ error: { code: 'locked', message: 'PIN locked', locked_until: check.lockedUntil } });
    } else {
      refuse(res, 409, 'pin_not_set', 'Set a PIN first');
    }
    return false;
  }

  const punchRoute = (okStatus: number, write: (punch: Punch, edit?: Edit) => Promise<Result>) =>
    withIdentity(async (req, res) => {
      const parsed = punchBody.safeParse(req.body);
      if (!parsed.success) throw new AppError('validation_error', 'Give your PIN, or a person and a reason');
      const body = parsed.data;
      const caller = callerOf(req, res);

      if ('pin' in body) {
        if (!(await pinIsRight(res, caller.staffId, body.pin))) return;
        const names = namesOf(await identity.listStaff());
        send(res, await write(caller), names, okStatus);
        return;
      }

      if (!staffOf(res).permissions.includes(MANAGE)) throw new AppError('forbidden', 'Forbidden');
      const people = await identity.listStaff();
      if (!people.some(({ id, isActive }) => isActive && id === body.staff_id)) {
        throw new AppError('not_found', 'Person not found');
      }
      const punch: Punch = { staffId: body.staff_id, deviceId: null, method: 'owner' };
      const edit = { staffId: caller.staffId, requestId: String(res.locals.requestId), reason: body.reason };
      send(res, await write(punch, edit), namesOf(people), okStatus);
    });

  app.post(
    '/api/v1/timeclock/clock-in',
    auth.requireStaff('timeclock.self'),
    csrf,
    punchRoute(201, (punch, edit) => timeclock.clockIn(punch, edit)),
  );

  app.post(
    '/api/v1/timeclock/clock-out',
    auth.requireStaff('timeclock.self'),
    csrf,
    punchRoute(200, (punch, edit) => timeclock.clockOut(punch.staffId, edit)),
  );

  app.get(
    '/api/v1/timeclock/entries',
    auth.requireStaff('timeclock.self'),
    withIdentity(async (req, res) => {
      const parsed = listQuery.safeParse(req.query);
      if (!parsed.success) throw new AppError('validation_error', 'Invalid filter');
      const { month, format, staff_id: staffId } = parsed.data;
      const ownId = callerOf(req, res).staffId;
      const isManager = staffOf(res).permissions.includes(MANAGE);
      if (!isManager && staffId !== undefined && staffId !== ownId) throw new AppError('forbidden', 'Forbidden');

      const people = await identity.listStaff();
      const names = namesOf(people);
      const entries = await timeclock.list({ ...madridMonth(month), staffId: isManager ? staffId : ownId });
      res.setHeader('Cache-Control', 'no-store');
      if (format === 'json') {
        const active = isManager ? people.filter(({ isActive }) => isActive) : [];
        res.json({
          items: entries.map((entry) => toJson(entry, names)),
          people: active.map(({ id, name }) => ({ id, name })),
        });
        return;
      }
      const rows = [RECORD_HEADER, ...entries.map((entry) => recordRow(entry, names))];
      res.setHeader('Content-Disposition', `attachment; filename="registro-jornada-${month}.${format}"`);
      if (format === 'csv') {
        res.type('text/csv; charset=utf-8').send(toCsv(rows));
        return;
      }
      const lines = [`Registro de jornada ${month}`, '', ...rows.map((row) => row.join(' | '))];
      res.type('application/pdf').send(textPdf(lines));
    }),
  );

  app.patch(
    '/api/v1/timeclock/entries/:id',
    auth.requireStaff(MANAGE),
    csrf,
    withIdentity(async (req, res) => {
      const parsed = correctionBody.safeParse(req.body);
      if (!parsed.success) throw new AppError('validation_error', 'Invalid correction');
      const { clock_in_at: clockInAt, clock_out_at: clockOutAt } = parsed.data;
      const correction = {
        reason: parsed.data.reason,
        ...(clockInAt ? { clockInAt } : {}),
        ...(clockOutAt ? { clockOutAt } : {}),
      };
      const editor = { staffId: callerOf(req, res).staffId, requestId: String(res.locals.requestId) };
      const names = namesOf(await identity.listStaff());
      send(res, await timeclock.correct(String(req.params.id), correction, editor), names);
    }),
  );
}
