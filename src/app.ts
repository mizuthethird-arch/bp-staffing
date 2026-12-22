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
import { createTimeclock } from './application/timeclock.js';
import type { CsrfOptions } from './http/csrf.js';
import { registerTimeclock } from './http/timeclock.js';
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
  now: () => Date;
}

/** Builds the Express app of bp-staffing: health routes from service-kit (/readyz checks MySQL and RabbitMQ) and the time clock. */
export function buildApp(deps: AppDeps): Express {
  const outbox = createOutbox({ producer: 'staffing', venueId: deps.venueId });
  const timeclock = createTimeclock({ pool: deps.pool, outbox, now: deps.now });
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerTimeclock(app, { ...deps, timeclock });
    },
  });
}
