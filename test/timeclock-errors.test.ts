import { createOutbox, type DbPool } from '@barpraza/service-kit';
import { describe, expect, it } from 'vitest';
import { createTimeclock } from '../src/application/timeclock.js';

describe('createTimeclock', () => {
  it('passes on a database error that is not a second open entry', async () => {
    const pool = { getConnection: () => Promise.reject(new Error('db down')) } as unknown as DbPool;
    const timeclock = createTimeclock({
      pool,
      outbox: createOutbox({ producer: 'staffing', venueId: 'v' }),
      now: () => new Date(),
    });
    await expect(timeclock.clockIn({ staffId: 's1', deviceId: null, method: 'app' })).rejects.toThrow('db down');
  });
});
