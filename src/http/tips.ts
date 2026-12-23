import { AppError, type createAuth } from '@barpraza/service-kit';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { TipPoolView, TipsError, TipsResult, TipsService } from '../application/tips.js';
import { daysBetween } from '../domain/madrid-time.js';
import type { Names } from '../domain/record.js';
import { toHours } from '../domain/tips.js';
import type { IdentityClient } from '../infrastructure/identity-client.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { staffFrom } from './session.js';
import { namesOf, withIdentity } from './with-identity.js';

export interface TipsRoutesDeps {
  auth: ReturnType<typeof createAuth>;
  tips: TipsService;
  identity: IdentityClient;
  csrf: CsrfOptions;
  staffCookie: string;
}

const MANAGE = 'schedule.manage';
const MAX_DAYS = 31;

const totalCents = z.int().min(1).max(10_000_000);
const rule = z.enum(['hours', 'equal']);

const poolBody = z
  .strictObject({ period_start: z.iso.date(), period_end: z.iso.date(), total_cents: totalCents, rule })
  .refine(({ period_start: start, period_end: end }) => {
    const days = daysBetween(start, end, MAX_DAYS + 1).length;
    return days > 0 && days <= MAX_DAYS;
  });
const changeBody = z
  .strictObject({ total_cents: totalCents.optional(), rule: rule.optional() })
  .refine((body) => Object.keys(body).length > 0);

const MESSAGE: Record<TipsError, string> = {
  not_found: 'Tip pool not found',
  period_overlaps: 'Another pool covers some of these days',
  pool_closed: 'The pool is closed',
  period_not_over: 'The period is not over',
  open_entries: 'Somebody has not clocked out',
  no_hours: 'Nobody worked in the period',
};

function toPoolJson(pool: TipPoolView, names: Names) {
  return {
    id: pool.id,
    period_start: pool.periodStart,
    period_end: pool.periodEnd,
    total_cents: pool.totalCents,
    rule: pool.rule,
    closed_at: pool.closedAt?.toISOString() ?? null,
    closed_by_name: pool.closedBy && (names.get(pool.closedBy) ?? pool.closedBy),
    shares: pool.shares.map((share) => ({
      staff_id: share.staffId,
      staff_name: names.get(share.staffId) ?? share.staffId,
      hours: toHours(share.minutes),
      amount_cents: share.amountCents,
    })),
  };
}

/** The tip pools for who has schedule.manage, and for each person what they got. */
export function registerTips(app: Express, deps: TipsRoutesDeps): void {
  const { auth, tips, identity } = deps;
  const csrf = requireCsrf(deps.csrf);
  const manage = auth.requireStaff(MANAGE);
  const callerId = (req: Request, res: Response) =>
    staffFrom(req, deps.staffCookie, (res.locals.staff as { userId: string }).userId).staffId;

  const readNames = async (): Promise<Names> => namesOf(await identity.listStaff());

  function send(res: Response, result: TipsResult, names: Names, okStatus = 200): void {
    if (result.ok) res.status(okStatus).json(toPoolJson(result.pool, names));
    else refuse(res, result.code === 'not_found' ? 404 : 409, result.code, MESSAGE[result.code]);
  }

  app.get('/api/v1/me/tips', auth.requireStaff('timeclock.self'), async (req, res) => {
    const own = await tips.listOwn(callerId(req, res));
    res.setHeader('Cache-Control', 'no-store').json({
      items: own.map((tip) => ({
        period_start: tip.periodStart,
        period_end: tip.periodEnd,
        hours: toHours(tip.minutes),
        amount_cents: tip.amountCents,
      })),
    });
  });

  app.get(
    '/api/v1/tips/pools',
    manage,
    withIdentity(async (_req, res) => {
      const names = await readNames();
      const pools = await tips.list();
      res.setHeader('Cache-Control', 'no-store').json({ items: pools.map((pool) => toPoolJson(pool, names)) });
    }),
  );

  app.post(
    '/api/v1/tips/pools',
    manage,
    csrf,
    withIdentity(async (req, res) => {
      const body = poolBody.safeParse(req.body);
      if (!body.success) throw new AppError('validation_error', 'Give a period of 1 to 31 days, a total and a rule');
      const names = await readNames();
      const { period_start: periodStart, period_end: periodEnd, total_cents, rule } = body.data;
      send(res, await tips.open({ periodStart, periodEnd, totalCents: total_cents, rule }), names, 201);
    }),
  );

  app.patch(
    '/api/v1/tips/pools/:id',
    manage,
    csrf,
    withIdentity(async (req, res) => {
      const body = changeBody.safeParse(req.body);
      if (!body.success) throw new AppError('validation_error', 'Give a total or a rule');
      const names = await readNames();
      const change = { totalCents: body.data.total_cents, rule: body.data.rule };
      send(res, await tips.change(String(req.params.id), change), names);
    }),
  );

  app.post(
    '/api/v1/tips/pools/:id/close',
    manage,
    csrf,
    withIdentity(async (req, res) => {
      const names = await readNames();
      const editor = { staffId: callerId(req, res), requestId: String(res.locals.requestId) };
      send(res, await tips.close(String(req.params.id), editor), names);
    }),
  );
}
