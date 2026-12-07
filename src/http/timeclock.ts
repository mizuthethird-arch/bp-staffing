import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express, Response } from 'express';
import { z } from 'zod';
import type { Result, Timeclock } from '../application/timeclock.js';
import { toCsv } from '../domain/csv.js';
import { madridMonth } from '../domain/madrid-time.js';
import { textPdf } from '../domain/pdf.js';
import { RECORD_HEADER, recordRow } from '../domain/record.js';
import type { TimeEntry } from '../domain/time-entry.js';
import { punchFrom } from './session.js';

type Auth = ReturnType<typeof createAuth>;
type Staff = { userId: string; permissions: string[] };

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

const correctionBody = z
  .strictObject({
    clock_in_at: instant.optional(),
    clock_out_at: instant.optional(),
    reason: z.string().trim().min(3).max(500),
  })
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

/** The API shape of an entry. */
export function toJson(entry: TimeEntry) {
  return {
    id: entry.id,
    staff_id: entry.staffId,
    clock_in_at: entry.clockInAt.toISOString(),
    clock_out_at: entry.clockOutAt?.toISOString() ?? null,
    device_id: entry.deviceId,
    method: entry.method,
    edited_by: entry.editedBy,
    edit_reason: entry.editReason,
    corrects_id: entry.correctsId,
    superseded: entry.supersededAt !== null,
  };
}

function send(res: Response, result: Result, okStatus = 200): void {
  if (result.ok) {
    res.status(okStatus).json(toJson(result.entry));
    return;
  }
  res.status(STATUS[result.code]).json({ error: { code: result.code, message: result.message } });
}

/** The /timeclock routes: clock-in and clock-out need timeclock.self, corrections schedule.manage. */
export function registerTimeclock(app: Express, auth: Auth, timeclock: Timeclock, staffCookie: string): void {
  app.post('/api/v1/timeclock/clock-in', auth.requireStaff('timeclock.self'), async (req, res) => {
    const staff = res.locals.staff as Staff;
    send(res, await timeclock.clockIn(punchFrom(req, staffCookie, staff.userId)), 201);
  });

  app.post('/api/v1/timeclock/clock-out', auth.requireStaff('timeclock.self'), async (req, res) => {
    const staff = res.locals.staff as Staff;
    send(res, await timeclock.clockOut(punchFrom(req, staffCookie, staff.userId).staffId));
  });

  app.get('/api/v1/timeclock/entries', auth.requireStaff('timeclock.self'), async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) throw new AppError('validation_error', 'Invalid filter');
    const staff = res.locals.staff as Staff;
    const ownId = punchFrom(req, staffCookie, staff.userId).staffId;
    const isManager = staff.permissions.includes('schedule.manage');
    if (!isManager && parsed.data.staff_id !== undefined && parsed.data.staff_id !== ownId) {
      throw new AppError('forbidden', 'Forbidden');
    }
    const entries = await timeclock.list({
      ...madridMonth(parsed.data.month),
      staffId: isManager ? parsed.data.staff_id : ownId,
    });
    const { month, format } = parsed.data;
    if (format === 'json') {
      res.json({ items: entries.map(toJson) });
      return;
    }
    res.setHeader('Content-Disposition', `attachment; filename="registro-jornada-${month}.${format}"`);
    if (format === 'csv') {
      res.type('text/csv; charset=utf-8').send(toCsv([RECORD_HEADER, ...entries.map(recordRow)]));
      return;
    }
    const lines = [
      `Registro de jornada ${month}`,
      '',
      RECORD_HEADER.join(' | '),
      ...entries.map((e) => recordRow(e).join(' | ')),
    ];
    res.type('application/pdf').send(textPdf(lines));
  });

  app.patch('/api/v1/timeclock/entries/:id', auth.requireStaff('schedule.manage'), async (req, res) => {
    const parsed = correctionBody.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Invalid correction');
    const staff = res.locals.staff as Staff;
    const { clock_in_at: clockInAt, clock_out_at: clockOutAt, reason } = parsed.data;
    const correction = { reason, ...(clockInAt ? { clockInAt } : {}), ...(clockOutAt ? { clockOutAt } : {}) };
    const editor = {
      staffId: punchFrom(req, staffCookie, staff.userId).staffId,
      requestId: String(res.locals.requestId),
    };
    send(res, await timeclock.correct(String(req.params.id), correction, editor));
  });
}
