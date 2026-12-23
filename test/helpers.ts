import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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
import type { Test } from 'supertest';
import { vi } from 'vitest';
import { buildApp } from '../src/app.js';

export const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

export const ORIGIN = 'https://bp.localhost';
export const CSRF = 'csrf-token';
export const PIN = '4826';
export const csrfOptions = { allowedOrigins: [ORIGIN], cookieName: '__Host-bp_csrf' };

export const PEOPLE = [
  { id: 'ana', name: 'Ana Núñez', isActive: true },
  { id: 'berta', name: 'Berta Lago', isActive: false },
  { id: 'luis', name: 'Luis Gil', isActive: true },
  { id: 'marta', name: 'Marta Ríos', isActive: true },
  { id: 'owner-1', name: 'Olga Vega', isActive: true },
  { id: 'pablo', name: 'Pablo Soto', isActive: true },
];

interface PinAnswer {
  result: 'ok' | 'wrong_pin' | 'locked' | 'no_pin';
  attemptsLeft: number | null;
  lockedUntil: string | null;
}

/** An identity client that knows PEOPLE and accepts every PIN until a test says otherwise. */
export function fakeIdentity() {
  return {
    checkPin: vi.fn<(staffId: string, pin: string) => Promise<PinAnswer | null>>(() =>
      Promise.resolve({ result: 'ok', attemptsLeft: null, lockedUntil: null }),
    ),
    listStaff: vi.fn(() => Promise.resolve(PEOPLE)),
  };
}

/** Supertest plugin that adds the Origin and the X-CSRF-Token of a call from the panel. */
export function csrf(req: Test): void {
  req.set('Origin', ORIGIN).set('X-CSRF-Token', CSRF);
}

/** Signs staff tokens with claims TestJwks has no option for, and serves its keys together with the new one. */
async function startStaffSigner(jwks: TestJwks) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { keys } = (await (await fetch(`${jwks.url}/jwks`)).json()) as { keys: unknown[] };
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'claims-key', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [...keys, key] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    signStaff: (claims: Record<string, unknown>): string => {
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        iss: jwks.issuer,
        aud: 'staff',
        iat: now,
        exp: now + 600,
        venue_id: BAR_PRAZA_VENUE_ID,
        ...claims,
      };
      const content = `${encode({ alg: 'ES256', kid: 'claims-key' })}.${encode(payload)}`;
      const signature = sign('sha256', Buffer.from(content), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return `${content}.${signature.toString('base64url')}`;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface Harness {
  mysql: MysqlHandle;
  db: TestDatabase;
  jwks: TestJwks;
  app: ReturnType<typeof buildApp>;
  clock: { now: Date };
  identity: ReturnType<typeof fakeIdentity>;
  staffCookie: (sub: string, claims?: Record<string, unknown>) => Promise<string>;
  ownerCookie: () => Promise<string>;
  close: () => Promise<void>;
}

/** Starts MySQL with the migrations, a test JWKS and the app on a clock the test moves. */
export async function startHarness(): Promise<Harness> {
  const mysql = await startMysql();
  const db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  const jwks = await startTestJwks();
  const signer = await startStaffSigner(jwks);
  const auth = createAuth({ jwksUrl: signer.url, issuer: jwks.issuer });
  const identity = fakeIdentity();
  const clock = { now: new Date('2026-12-07T08:00:00.000Z') };
  const app = buildApp({
    serviceName: 'bp-staffing',
    pool: db.pool,
    logger: createLogger('silent'),
    broker,
    auth,
    identity,
    csrf: csrfOptions,
    venueId: BAR_PRAZA_VENUE_ID,
    staffCookie: 'bp_staff',
    panelUrl: ORIGIN,
    now: () => clock.now,
  });
  const cookies = (claims: Record<string, unknown>) =>
    Promise.resolve(`bp_staff=${signer.signStaff(claims)}; ${csrfOptions.cookieName}=${CSRF}`);
  return {
    mysql,
    db,
    jwks,
    app,
    clock,
    identity,
    staffCookie: (sub, claims = {}) => cookies({ sub, role: 'floor', permissions: ['timeclock.self'], ...claims }),
    ownerCookie: () => cookies({ sub: 'owner-1', role: 'owner', permissions: ['timeclock.self', 'schedule.manage'] }),
    close: async () => {
      await signer.close();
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
