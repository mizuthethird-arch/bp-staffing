import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  listenForShutdown,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { purgeExpiredEntries } from './application/retention.js';
import { loadStaffingConfig } from './config.js';
import { createIdentityClient } from './infrastructure/identity-client.js';

const config = loadStaffingConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'staffing',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});

const app = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  venueId: config.VENUE_ID,
  staffCookie: config.STAFF_COOKIE,
  panelUrl: config.PANEL_URL,
  now: () => new Date(),
  auth,
  identity: createIdentityClient({ identityUrl: config.IDENTITY_URL, getServiceToken: auth.getServiceToken }),
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
});

const DAY_MS = 24 * 60 * 60 * 1000;
const purge = () => {
  purgeExpiredEntries(pool, new Date())
    .then((deleted) => logger.info({ deleted }, 'time entry retention ran'))
    .catch((error: unknown) => logger.error({ err: error }, 'time entry retention failed'));
};
purge();
const retention = setInterval(purge, DAY_MS);

const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [
    { stop: async () => clearInterval(retention) },
    relay,
    { stop: () => broker.close() },
    { stop: async () => valkey.disconnect() },
  ],
});
