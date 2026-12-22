import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIdentityClient, IdentityUnavailable } from '../src/infrastructure/identity-client.js';

const okCheck = { result: 'ok', attempts_left: null, locked_until: null };
const people = {
  staff: [
    { id: 'marta', name: 'Marta Ríos', is_active: true },
    { id: 'berta', name: 'Berta Lago', is_active: false },
  ],
};
const getServiceToken = vi.fn();
const client = () => createIdentityClient({ identityUrl: 'http://identity:3000', getServiceToken });
const answer = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

const failures: [string, () => ReturnType<typeof vi.fn>][] = [
  ['a 500', () => answer(500, {})],
  ['a 400', () => answer(400, {})],
  ['a 401', () => answer(401, {})],
  ['a 403', () => answer(403, {})],
  ['a 200 with a bad body', () => answer(200, { result: 'maybe', staff: [{ id: 'marta' }] })],
  ['a 200 that is not JSON', () => vi.fn().mockResolvedValue(new Response('<html>'))],
  ['a refused connection', () => vi.fn().mockRejectedValue(new TypeError('fetch failed'))],
  ['a timeout', () => vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'))],
];

beforeEach(() => {
  getServiceToken.mockReset().mockResolvedValue('service-token');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('checkPin', () => {
  it('posts the PIN in the body with a staff.pin service token and a timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = answer(200, okCheck);
    vi.stubGlobal('fetch', fetchMock);
    expect(await client().checkPin('marta', '4826')).toEqual({ result: 'ok', attemptsLeft: null, lockedUntil: null });
    expect(getServiceToken).toHaveBeenCalledWith('staff.pin');
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://identity:3000/internal/staff/marta/pin-check');
    expect(options.method).toBe('POST');
    expect(options.headers).toMatchObject({
      authorization: 'Bearer service-token',
      'content-type': 'application/json',
    });
    expect(JSON.parse(String(options.body))).toEqual({ pin: '4826' });
    expect(options.signal).toBe(timeout.mock.results[0]?.value);
  });

  it.each([
    [
      { result: 'wrong_pin', attempts_left: 3, locked_until: null },
      { result: 'wrong_pin', attemptsLeft: 3, lockedUntil: null },
    ],
    [
      { result: 'locked', attempts_left: null, locked_until: '2026-12-07T08:15:00.000Z' },
      { result: 'locked', attemptsLeft: null, lockedUntil: '2026-12-07T08:15:00.000Z' },
    ],
    [
      { result: 'no_pin', attempts_left: null, locked_until: null },
      { result: 'no_pin', attemptsLeft: null, lockedUntil: null },
    ],
  ])('reads the answer %j', async (body, expected) => {
    vi.stubGlobal('fetch', answer(200, body));
    expect(await client().checkPin('marta', '4826')).toEqual(expected);
  });

  it('is null for a person identity does not know', async () => {
    vi.stubGlobal('fetch', answer(404, { error: { code: 'not_found', message: 'x' } }));
    expect(await client().checkPin('nobody', '4826')).toBeNull();
  });

  it('encodes the id, so it cannot reach another route of identity', async () => {
    const fetchMock = answer(404, {});
    vi.stubGlobal('fetch', fetchMock);
    await client().checkPin('../customers?a=1', '4826');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://identity:3000/internal/staff/..%2Fcustomers%3Fa%3D1/pin-check');
  });

  it.each(failures)('throws IdentityUnavailable on %s', async (_name, make) => {
    vi.stubGlobal('fetch', make());
    await expect(client().checkPin('marta', '4826')).rejects.toBeInstanceOf(IdentityUnavailable);
  });

  it('throws IdentityUnavailable when no service token can be had', async () => {
    const fetchMock = answer(200, okCheck);
    vi.stubGlobal('fetch', fetchMock);
    getServiceToken.mockRejectedValue(new Error('identity down'));
    await expect(client().checkPin('marta', '4826')).rejects.toBeInstanceOf(IdentityUnavailable);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('listStaff', () => {
  it('reads the people with a staff.read service token and a timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = answer(200, people);
    vi.stubGlobal('fetch', fetchMock);
    expect(await client().listStaff()).toEqual([
      { id: 'marta', name: 'Marta Ríos', isActive: true },
      { id: 'berta', name: 'Berta Lago', isActive: false },
    ]);
    expect(getServiceToken).toHaveBeenCalledWith('staff.read');
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://identity:3000/internal/staff');
    expect(options.method ?? 'GET').toBe('GET');
    expect(options.headers).toMatchObject({ authorization: 'Bearer service-token' });
    expect(options.signal).toBe(timeout.mock.results[0]?.value);
  });

  it.each([...failures, ['a 404', () => answer(404, {})] as (typeof failures)[number]])(
    'throws IdentityUnavailable on %s',
    async (_name, make) => {
      vi.stubGlobal('fetch', make());
      await expect(client().listStaff()).rejects.toBeInstanceOf(IdentityUnavailable);
    },
  );

  it('throws IdentityUnavailable when no service token can be had', async () => {
    const fetchMock = answer(200, people);
    vi.stubGlobal('fetch', fetchMock);
    getServiceToken.mockRejectedValue(new Error('identity down'));
    await expect(client().listStaff()).rejects.toBeInstanceOf(IdentityUnavailable);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
