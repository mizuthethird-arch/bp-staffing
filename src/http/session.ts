import type { Request } from 'express';
import { z } from 'zod';
import type { Punch } from '../application/timeclock.js';
import { readCookie } from './csrf.js';

const claimsSchema = z.object({
  amr: z.string().optional(),
  dev: z.string().max(36).optional(),
  stf: z.string().min(1).max(36).optional(),
});

function claimsOf(req: Request, cookieName: string): z.infer<typeof claimsSchema> {
  try {
    const payload = readCookie(req, cookieName).split('.')[1] ?? '';
    return claimsSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
  } catch {
    return {};
  }
}

/**
 * Who punches and where, from the staff token that requireStaff already verified. The staff member id is
 * the stf claim (the token subject when absent). The device is kept only for a PIN unlock on a paired one.
 */
export function punchFrom(req: Request, cookieName: string, userId: string): Punch {
  const claims = claimsOf(req, cookieName);
  return {
    staffId: claims.stf ?? userId,
    deviceId: claims.amr === 'pin' ? (claims.dev ?? null) : null,
    method: 'pin',
  };
}
