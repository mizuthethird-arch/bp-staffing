import { z } from 'zod';

const TIMEOUT_MS = 2000;

const pinCheckSchema = z
  .object({
    result: z.enum(['ok', 'wrong_pin', 'locked', 'no_pin']),
    attempts_left: z.number().nullable(),
    locked_until: z.string().nullable(),
  })
  .transform((body) => ({
    result: body.result,
    attemptsLeft: body.attempts_left,
    lockedUntil: body.locked_until,
  }));

const staffSchema = z.object({
  staff: z.array(
    z
      .object({ id: z.string(), name: z.string(), is_active: z.boolean() })
      .transform((person) => ({ id: person.id, name: person.name, isActive: person.is_active })),
  ),
});

export type PinCheck = z.infer<typeof pinCheckSchema>;
export type StaffPerson = z.infer<typeof staffSchema>['staff'][number];

/** bp-identity could not check a PIN or give the names. */
export class IdentityUnavailable extends Error {}

export interface IdentityClientOptions {
  identityUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Asks bp-identity, with a service token, for the names of the staff and to check a PIN. */
export function createIdentityClient({ identityUrl, getServiceToken }: IdentityClientOptions) {
  const ask = async <T>(scope: string, path: string, pin: string | null, read: (res: Response) => Promise<T>) => {
    try {
      const token = await getServiceToken(scope);
      const response = await fetch(`${identityUrl}/internal/staff${path}`, {
        ...(pin === null ? {} : { method: 'POST', body: JSON.stringify({ pin }) }),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return await read(response);
    } catch (error) {
      throw new IdentityUnavailable('Identity cannot be asked now', { cause: error });
    }
  };

  return {
    /** The result of the PIN, or null when there is no active person with this id. */
    checkPin: (staffId: string, pin: string): Promise<PinCheck | null> =>
      ask('staff.pin', `/${encodeURIComponent(staffId)}/pin-check`, pin, async (response) => {
        if (response.status === 404) return null;
        return pinCheckSchema.parse(await bodyOf(response));
      }),
    /** Everyone who has been on the staff, active or not. */
    listStaff: (): Promise<StaffPerson[]> =>
      ask('staff.read', '', null, async (response) => staffSchema.parse(await bodyOf(response)).staff),
  };
}

async function bodyOf(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`identity answered ${String(response.status)}`);
  return response.json();
}

export type IdentityClient = ReturnType<typeof createIdentityClient>;
