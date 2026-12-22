import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { punchFrom } from '../src/http/session.js';

const token = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const req = (cookie?: string) => ({ headers: cookie === undefined ? {} : { cookie } }) as Request;

describe('punchFrom', () => {
  it('is method pin with the device of a PIN unlock, and uses the staff member id', () => {
    const cookie = `other=1; bp_staff=${token({ amr: 'pin', dev: 'device-1', stf: 'staff-9' })}`;
    expect(punchFrom(req(cookie), 'bp_staff', 'user-1')).toEqual({
      staffId: 'staff-9',
      deviceId: 'device-1',
      method: 'pin',
    });
  });

  it('is method pin without a device when the token names none', () => {
    expect(punchFrom(req(`bp_staff=${token({ amr: 'pin' })}`), 'bp_staff', 'user-1')).toEqual({
      staffId: 'user-1',
      deviceId: null,
      method: 'pin',
    });
  });

  it('is method pin without a device for a password sign-in, without a cookie or with a token it cannot read', () => {
    const noDevice = { staffId: 'user-1', deviceId: null, method: 'pin' };
    expect(punchFrom(req(`bp_staff=${token({ amr: 'password', dev: 'device-1' })}`), 'bp_staff', 'user-1')).toEqual(
      noDevice,
    );
    expect(punchFrom(req(), 'bp_staff', 'user-1')).toEqual(noDevice);
    expect(punchFrom(req('bp_staff=not-a-jwt'), 'bp_staff', 'user-1')).toEqual(noDevice);
    expect(punchFrom(req(`bp_staff=${token({ dev: 'x'.repeat(40) })}`), 'bp_staff', 'user-1')).toEqual(noDevice);
  });
});
