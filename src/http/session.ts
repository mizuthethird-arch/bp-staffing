import type { Request } from 'express';
import { z } from 'zod';
import type { Punch } from '../application/timeclock.js';

const claimsSchema = z.object({
  amr: z.string().optional(),
  dev: z.string().max(36).optional(),
  stf: z.string().min(1).max(36).optional(),
});

function readCookie(req: Request, name: string): string {
  const pairs = (req.headers.cookie ?? '').split(';').map((pair) => pair.trim().split('='));
  return pairs.find(([key]) => key === name)?.[1] ?? '';
}

function claimsOf(req: Request, cookieName: string): z.infer<typeof claimsSchema> {
  try {
    const payload = readCookie(req, cookieName).split('.')[1] ?? '';
    return claimsSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
  } catch {
    return {};
  }
}

/**
 * Who punched and how, from the staff token that requireStaff already verified. The staff member id is
 * the stf claim (the token subject when absent). A PIN unlock on a paired device (amr pin) is method pin
 * with that device; any other sign-in is method app.
 */
export function punchFrom(req: Request, cookieName: string, userId: string): Punch {
  const claims = claimsOf(req, cookieName);
  const staffId = claims.stf ?? userId;
  return claims.amr === 'pin'
    ? { staffId, deviceId: claims.dev ?? null, method: 'pin' }
    : { staffId, deviceId: null, method: 'app' };
}
