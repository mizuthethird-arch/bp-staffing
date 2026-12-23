import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-staffing on top of the common ones. */
export function loadStaffingConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1),
      VALKEY_URL: z.url(),
      IDENTITY_URL: z.url(),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      PANEL_URL: z.url().default('https://bp.localhost'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}
