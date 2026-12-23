import type { Request, Response } from 'express';
import type { Names } from '../domain/record.js';
import { IdentityUnavailable, type StaffPerson } from '../infrastructure/identity-client.js';
import { refuse } from './body.js';

const RETRY_AFTER_SECONDS = '5';

export const namesOf = (people: StaffPerson[]): Names => new Map(people.map(({ id, name }) => [id, name]));

/** Runs a handler and answers 503 when identity cannot be asked. */
export function withIdentity(handler: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      await handler(req, res);
    } catch (error) {
      if (!(error instanceof IdentityUnavailable)) throw error;
      res.setHeader('Retry-After', RETRY_AFTER_SECONDS);
      refuse(res, 503, 'identity_unavailable', 'Try again in a moment');
    }
  };
}
