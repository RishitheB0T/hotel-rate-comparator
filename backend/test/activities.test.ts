import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { ApplicationFailure, CancelledFailure } from '@temporalio/activity';
import type { Logger } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { createApp } from '../src/server/app';
import { SupplierRequest } from '../src/shared/types';
import { createActivities, retryAfterMs } from '../src/temporal/activities';

const REQUEST: SupplierRequest = { city: 'Paris', checkIn: '2030-06-01', checkOut: '2030-06-02' };
const HOTELS = [
  { hotelId: 'PAR-001', name: 'Hotel Le Marais', price: 180.5 },
  { hotelId: 'PAR-002', name: 'Montmartre Suites', price: 149 },
];

const silentLogger: Logger = { log() {}, trace() {}, debug() {}, info() {}, warn() {}, error() {} };

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function activityEnv() {
  return new MockActivityEnvironment(
    { workflowExecution: { workflowId: 'hotel-search-123', runId: 'run-1' }, activityType: 'fetchSupplierAHotels' },
    { logger: silentLogger },
  );
}

function setup(fetchImpl: jest.Mock) {
  const activities = createActivities({
    supplierBaseUrl: 'http://suppliers.test',
    fetch: fetchImpl as unknown as typeof fetch,
    heartbeatIntervalMs: 10,
  });
  return { env: activityEnv(), activities };
}

async function failureOf(promise: Promise<unknown>): Promise<ApplicationFailure> {
  try {
    await promise;
  } catch (err) {
    return err as ApplicationFailure;
  }
  throw new Error('expected the activity to fail');
}

describe('supplier activities (stubbed HTTP)', () => {
  it('calls the right supplier endpoint with the search parameters', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(jsonResponse({ hotels: HOTELS }));
    const { env, activities } = setup(fetchImpl);

    await expect(env.run(activities.fetchSupplierBHotels, { ...REQUEST, behavior: 'delay' })).resolves.toEqual(HOTELS);

    const url = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('http://suppliers.test/supplierB/hotels');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      city: 'Paris',
      checkIn: '2030-06-01',
      checkOut: '2030-06-02',
      behavior: 'delay',
      requestId: 'hotel-search-123',
    });
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('returns an empty list when the supplier has no hotels', async () => {
    const { env, activities } = setup(jest.fn().mockResolvedValue(jsonResponse({ hotels: [] })));
    await expect(env.run(activities.fetchSupplierAHotels, REQUEST)).resolves.toEqual([]);
  });

  it('treats 204 No Content as an empty list', async () => {
    const { env, activities } = setup(jest.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(env.run(activities.fetchSupplierAHotels, REQUEST)).resolves.toEqual([]);
  });

  it('throws a retryable error on a server error, so Temporal retries it', async () => {
    const { env, activities } = setup(jest.fn().mockResolvedValue(jsonResponse({ error: 'down' }, 503)));
    const failure = await failureOf(env.run(activities.fetchSupplierAHotels, REQUEST));

    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure.type).toBe('SupplierServerError');
    expect(failure.nonRetryable).toBe(false);
    expect(failure.message).toBe('Supplier A returned HTTP 503');
  });

  it('retries a rate-limited (429) call after the delay the supplier asked for', async () => {
    const { env, activities } = setup(
      jest.fn().mockResolvedValue(jsonResponse({ error: 'slow down' }, 429, { 'retry-after': '1' })),
    );
    const failure = await failureOf(env.run(activities.fetchSupplierAHotels, REQUEST));

    expect(failure.type).toBe('SupplierRateLimited');
    expect(failure.nonRetryable).toBe(false);
    expect(failure.nextRetryDelay).toBe(1000);
  });

  it('falls back to the normal retry backoff when a 429 has no Retry-After', async () => {
    const { env, activities } = setup(jest.fn().mockResolvedValue(jsonResponse({}, 429)));
    const failure = await failureOf(env.run(activities.fetchSupplierAHotels, REQUEST));

    expect(failure.type).toBe('SupplierRateLimited');
    expect(failure.nextRetryDelay).toBeUndefined();
  });

  it('lets network errors through as retryable errors', async () => {
    const { env, activities } = setup(jest.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(env.run(activities.fetchSupplierAHotels, REQUEST)).rejects.toThrow('fetch failed');
  });

  it('does not retry a 4xx response', async () => {
    const { env, activities } = setup(jest.fn().mockResolvedValue(jsonResponse({ error: 'bad' }, 400)));
    const failure = await failureOf(env.run(activities.fetchSupplierAHotels, REQUEST));

    expect(failure.type).toBe('SupplierBadRequest');
    expect(failure.nonRetryable).toBe(true);
  });

  it('does not retry an invalid payload', async () => {
    const { env, activities } = setup(
      jest.fn().mockResolvedValue(jsonResponse({ hotels: [{ hotelId: 'X', name: 'No price' }] })),
    );
    const failure = await failureOf(env.run(activities.fetchSupplierAHotels, REQUEST));

    expect(failure.type).toBe('SupplierInvalidResponse');
    expect(failure.nonRetryable).toBe(true);
  });

  it('does not retry a body that is not JSON', async () => {
    const { env, activities } = setup(jest.fn().mockResolvedValue(new Response('<html>oops</html>', { status: 200 })));
    const failure = await failureOf(env.run(activities.fetchSupplierAHotels, REQUEST));
    expect(failure.type).toBe('SupplierInvalidResponse');
  });

  it('heartbeats while waiting and aborts the HTTP call when cancelled', async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = jest.fn((_url: URL, init: RequestInit) => {
      signal = init.signal ?? undefined;
      // A supplier that never answers unless the request is aborted.
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal?.reason));
      });
    });
    const { env, activities } = setup(fetchImpl);
    const heartbeats = jest.fn();
    env.on('heartbeat', heartbeats);

    const running = env.run(activities.fetchSupplierAHotels, REQUEST);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(heartbeats).toHaveBeenCalled();

    env.cancel();
    await expect(running).rejects.toBeInstanceOf(CancelledFailure);
    expect(signal?.aborted).toBe(true);
  });
});

describe('retryAfterMs()', () => {
  const now = Date.parse('2030-01-01T00:00:00Z');

  it.each([
    ['1', 1000],
    ['0.5', 500],
    ['60', 2000], // capped so we stay inside the 5s supplier budget
    ['Tue, 01 Jan 2030 00:00:01 GMT', 1000],
  ])('reads "%s" as %i ms', (header, expected) => {
    expect(retryAfterMs(header, now)).toBe(expected);
  });

  it.each([[null], ['soon'], ['-3']])('ignores %p', (header) => {
    expect(retryAfterMs(header, now)).toBeUndefined();
  });
});

describe('supplier activities against the real mock supplier API', () => {
  let server: Server;
  let activities: ReturnType<typeof createActivities>;

  beforeAll(() => {
    server = createApp({ suppliers: { A: { delayMs: 50 }, B: { delayMs: 50 } } }).listen(0);
    const { port } = server.address() as AddressInfo;
    activities = createActivities({ supplierBaseUrl: `http://127.0.0.1:${port}`, heartbeatIntervalMs: 20 });
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('gets hotels with hotelId, name and price', async () => {
    const hotels = await activityEnv().run(activities.fetchSupplierAHotels, REQUEST);
    expect(hotels.length).toBeGreaterThan(0);
    expect(hotels[0]).toEqual({ hotelId: expect.any(String), name: expect.any(String), price: expect.any(Number) });
  });

  it('gets an empty list from an empty supplier', async () => {
    await expect(activityEnv().run(activities.fetchSupplierBHotels, { ...REQUEST, behavior: 'empty' })).resolves.toEqual([]);
  });

  it('turns a supplier error into a retryable failure', async () => {
    const failure = await failureOf(activityEnv().run(activities.fetchSupplierBHotels, { ...REQUEST, behavior: 'error' }));
    expect(failure.type).toBe('SupplierServerError');
    expect(failure.nonRetryable).toBe(false);
  });

  it('succeeds against a flaky supplier on the third attempt', async () => {
    const flaky = { ...REQUEST, behavior: 'flaky' as const };
    // Same workflow id in each run, so the supplier sees three attempts of one search.
    await expect(activityEnv().run(activities.fetchSupplierAHotels, flaky)).rejects.toThrow('HTTP 500');
    await expect(activityEnv().run(activities.fetchSupplierAHotels, flaky)).rejects.toThrow('HTTP 500');
    await expect(activityEnv().run(activities.fetchSupplierAHotels, flaky)).resolves.not.toHaveLength(0);
  });
});
