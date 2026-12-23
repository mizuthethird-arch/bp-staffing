import {
  createOutbox,
  createService,
  pingBroker,
  pingDb,
  type Broker,
  type createAuth,
  type DbPool,
} from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { createRota } from './application/rota.js';
import { createTimeclock } from './application/timeclock.js';
import { createTips } from './application/tips.js';
import type { CsrfOptions } from './http/csrf.js';
import { registerRota } from './http/rota.js';
import { registerTimeclock } from './http/timeclock.js';
import { registerTips } from './http/tips.js';
import type { IdentityClient } from './infrastructure/identity-client.js';

export interface AppDeps {
  serviceName: string;
  pool: DbPool;
  logger: Logger;
  broker: Broker;
  auth: ReturnType<typeof createAuth>;
  identity: IdentityClient;
  csrf: CsrfOptions;
  venueId: string;
  /** Name of the staff access cookie. */
  staffCookie: string;
  /** Public address of the panel. */
  panelUrl: string;
  now: () => Date;
}

/** Builds the Express app of bp-staffing: health routes from service-kit (/readyz checks MySQL and RabbitMQ) the time clock, the rota and the tips. */
export function buildApp(deps: AppDeps): Express {
  const outbox = createOutbox({ producer: 'staffing', venueId: deps.venueId });
  const store = { pool: deps.pool, outbox, now: deps.now };
  const timeclock = createTimeclock(store);
  const rota = createRota(store);
  const tips = createTips(store);
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerTimeclock(app, { ...deps, timeclock });
      registerRota(app, { ...deps, rota });
      registerTips(app, { ...deps, tips });
    },
  });
}
