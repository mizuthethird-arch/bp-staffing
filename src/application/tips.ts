import { randomUUID } from 'node:crypto';
import { createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { addDays, madridDay } from '../domain/madrid-time.js';
import { splitTips, type TipRule, type TipShare } from '../domain/tips.js';
import {
  closePool,
  hasOpenEntries,
  insertPool,
  listAllocations,
  listPools,
  listTipsOf,
  lockPool,
  sumWorkedMinutes,
  updatePool,
  type OwnTip,
  type TipPool,
} from '../infrastructure/tips-store.js';

export type TipPoolView = TipPool & { shares: TipShare[] };

export type TipsError =
  'not_found' | 'period_overlaps' | 'pool_closed' | 'period_not_over' | 'open_entries' | 'no_hours';
export type TipsResult = { ok: true; pool: TipPoolView } | { ok: false; code: TipsError };

export interface TipsDeps {
  pool: DbPool;
  outbox: Outbox;
  now: () => Date;
}

type Db = Pick<PoolConnection, 'query'>;

const isDuplicate = (error: unknown) => (error as { code?: unknown }).code === 'ER_DUP_ENTRY';
const refuse = (code: TipsError): TipsResult => ({ ok: false, code });

function periodOf(pool: TipPool): { from: Date; to: Date } {
  return { from: madridDay(pool.periodStart), to: madridDay(addDays(pool.periodEnd, 1)) };
}

/** The tips of a period and how they are shared. Closing a pool fixes the shares for good. */
export function createTips({ pool: db, outbox, now }: TipsDeps) {
  const audit = createAudit(outbox);

  /** The shares of a closed pool, or the split an open one would have now. */
  async function withShares(source: Db, pool: TipPool): Promise<TipPoolView> {
    if (pool.closedAt) return { ...pool, shares: await listAllocations(source, pool.id) };
    const { from, to } = periodOf(pool);
    const worked = await sumWorkedMinutes(source, from, to);
    return { ...pool, shares: splitTips(pool.totalCents, pool.rule, worked) };
  }

  return {
    async list(): Promise<TipPoolView[]> {
      const views: TipPoolView[] = [];
      for (const pool of await listPools(db)) views.push(await withShares(db, pool));
      return views;
    },

    listOwn: (staffId: string): Promise<OwnTip[]> => listTipsOf(db, staffId),

    async open(input: Pick<TipPool, 'periodStart' | 'periodEnd' | 'totalCents' | 'rule'>): Promise<TipsResult> {
      const pool: TipPool = { ...input, id: randomUUID(), closedAt: null, closedBy: null };
      try {
        await withTransaction(db, (tx) => insertPool(tx, pool, now()));
      } catch (error) {
        if (isDuplicate(error)) return refuse('period_overlaps');
        throw error;
      }
      return { ok: true, pool: await withShares(db, pool) };
    },

    change(id: string, change: { totalCents?: number | undefined; rule?: TipRule | undefined }): Promise<TipsResult> {
      return withTransaction(db, async (tx): Promise<TipsResult> => {
        const pool = await lockPool(tx, id);
        if (!pool) return refuse('not_found');
        if (pool.closedAt) return refuse('pool_closed');
        const totalCents = change.totalCents ?? pool.totalCents;
        const rule = change.rule ?? pool.rule;
        await updatePool(tx, id, totalCents, rule);
        return { ok: true, pool: await withShares(tx, { ...pool, totalCents, rule }) };
      });
    },

    /** Fixes the shares once the period is over and everyone has clocked out. */
    close(id: string, editor: { staffId: string; requestId: string }): Promise<TipsResult> {
      const at = now();
      return withTransaction(db, async (tx): Promise<TipsResult> => {
        const pool = await lockPool(tx, id);
        if (!pool) return refuse('not_found');
        if (pool.closedAt) return refuse('pool_closed');
        const { from, to } = periodOf(pool);
        if (at < to) return refuse('period_not_over');
        if (await hasOpenEntries(tx, from, to)) return refuse('open_entries');
        const { shares } = await withShares(tx, pool);
        if (shares.length === 0) return refuse('no_hours');

        await closePool(tx, id, at, editor.staffId, shares);
        await audit(tx, {
          actor_kind: 'staff',
          actor_id: editor.staffId,
          action: 'tips.closed',
          entity: 'tip_pool',
          entity_id: id,
          data: {
            period_start: pool.periodStart,
            period_end: pool.periodEnd,
            total_cents: String(pool.totalCents),
            rule: pool.rule,
          },
          request_id: editor.requestId,
        });
        return { ok: true, pool: { ...pool, closedAt: at, closedBy: editor.staffId, shares } };
      });
    },
  };
}

export type TipsService = ReturnType<typeof createTips>;
