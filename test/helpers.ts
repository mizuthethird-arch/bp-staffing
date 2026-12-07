import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import {
  BAR_PRAZA_VENUE_ID,
  startMysql,
  startTestJwks,
  type MysqlHandle,
  type TestDatabase,
  type TestJwks,
} from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { buildApp } from '../src/app.js';

export const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

export interface Harness {
  mysql: MysqlHandle;
  db: TestDatabase;
  jwks: TestJwks;
  app: ReturnType<typeof buildApp>;
  clock: { now: Date };
  staffCookie: (sub: string) => Promise<string>;
  ownerCookie: () => Promise<string>;
  close: () => Promise<void>;
}

/** Starts MySQL with the migrations, a test JWKS and the app on a clock the test moves. */
export async function startHarness(): Promise<Harness> {
  const mysql = await startMysql();
  const db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  const jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const clock = { now: new Date('2026-12-07T08:00:00.000Z') };
  const app = buildApp({
    serviceName: 'bp-staffing',
    pool: db.pool,
    logger: createLogger('silent'),
    broker,
    auth,
    venueId: BAR_PRAZA_VENUE_ID,
    staffCookie: 'bp_staff',
    now: () => clock.now,
  });
  return {
    mysql,
    db,
    jwks,
    app,
    clock,
    staffCookie: async (sub) =>
      `bp_staff=${await jwks.signStaffToken({ role: 'floor', perms: ['timeclock.self'], sub })}`,
    ownerCookie: async () =>
      `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms: ['timeclock.self', 'schedule.manage'], sub: 'owner-1' })}`,
    close: async () => {
      await jwks.close();
      await db.drop();
      await mysql.stop();
    },
  };
}

/** The outbox rows of one event type, oldest first, as their envelope. */
export async function outboxOf(db: TestDatabase, type: string): Promise<{ data: Record<string, unknown> }[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT payload FROM outbox WHERE type = ? ORDER BY occurred_at, id',
    [type],
  );
  return rows.map(
    (row) =>
      (typeof row['payload'] === 'string' ? JSON.parse(row['payload']) : row['payload']) as {
        data: Record<string, unknown>;
      },
  );
}
