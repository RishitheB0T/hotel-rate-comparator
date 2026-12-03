import http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  ApplicationFailure,
  CancelledFailure,
  WorkflowExecutionAlreadyStartedError,
  WorkflowFailedError,
} from '@temporalio/client';
import { RetryState } from '@temporalio/common';
import request from 'supertest';
import { createApp } from '../src/server/app';
import { HotelSearchService, SearchError, toSearchError } from '../src/server/search-service';
import { HotelSearchResult } from '../src/shared/types';

const NOW = () => new Date('2030-01-10T12:00:00Z');
const BODY = { city: 'London', checkIn: '2030-02-01', checkOut: '2030-02-03' };

const FOUND: HotelSearchResult = {
  status: 'found',
  best: { hotelId: 'LON-004', name: 'Shoreditch Lofts', price: 250, supplier: 'B' },
  offers: [{ hotelId: 'LON-004', name: 'Shoreditch Lofts', price: 250, supplier: 'B' }],
  suppliers: [
    { supplier: 'A', status: 'failed', hotelCount: 0, error: 'HTTP 500' },
    { supplier: 'B', status: 'ok', hotelCount: 1 },
  ],
};

interface FakeService {
  search: jest.MockedFunction<HotelSearchService['search']>;
  cancel: jest.MockedFunction<HotelSearchService['cancel']>;
  progress: jest.MockedFunction<HotelSearchService['progress']>;
}

function fakeService(overrides: Partial<FakeService> = {}): FakeService {
  return {
    search: jest.fn<ReturnType<HotelSearchService['search']>, Parameters<HotelSearchService['search']>>().mockResolvedValue(FOUND),
    cancel: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
    progress: jest
      .fn<ReturnType<HotelSearchService['progress']>, [string]>()
      .mockResolvedValue({ suppliers: { A: 'pending', B: 'ok' }, done: false }),
    ...overrides,
  };
}

const appWith = (service = fakeService(), allowSimulation = true) =>
  createApp({ searchService: service, allowSimulation, now: NOW });

describe('POST /api/search-hotels', () => {
  it('returns the cheapest hotel found by the workflow', async () => {
    const service = fakeService();
    const res = await request(appWith(service))
      .post('/api/search-hotels')
      .send({ ...BODY, searchId: 'search-0001' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ searchId: 'search-0001', ...FOUND });
    expect(service.search).toHaveBeenCalledWith('search-0001', { ...BODY, simulate: undefined });
  });

  it('generates a search id when the client does not send one', async () => {
    const service = fakeService();
    const res = await request(appWith(service)).post('/api/search-hotels').send(BODY);

    expect(res.status).toBe(200);
    expect(res.body.searchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(service.search.mock.calls[0][0]).toBe(res.body.searchId);
  });

  it('passes "No hotels found" through as a normal response', async () => {
    const noHotels: HotelSearchResult = { status: 'no_hotels', message: 'No hotels found', suppliers: [] };
    const res = await request(appWith(fakeService({ search: jest.fn().mockResolvedValue(noHotels) })))
      .post('/api/search-hotels')
      .send(BODY);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'no_hotels', message: 'No hotels found' });
  });

  it('forwards supplier simulation options', async () => {
    const service = fakeService();
    await request(appWith(service))
      .post('/api/search-hotels')
      .send({ ...BODY, simulate: { A: 'timeout', B: 'flaky' } });

    expect(service.search.mock.calls[0][1].simulate).toEqual({ A: 'timeout', B: 'flaky' });
  });

  it('rejects simulation options when simulation is disabled', async () => {
    const res = await request(appWith(fakeService(), false))
      .post('/api/search-hotels')
      .send({ ...BODY, simulate: { A: 'error' } });
    expect(res.status).toBe(400);
  });

  it.each([
    ['a missing city', { checkIn: '2030-02-01', checkOut: '2030-02-03' }, 'city'],
    ['a one-letter city', { ...BODY, city: 'L' }, 'city'],
    ['a badly formatted date', { ...BODY, checkIn: '01/02/2030' }, 'checkIn'],
    ['an impossible date', { ...BODY, checkIn: '2030-02-30' }, 'checkIn'],
    ['check-out before check-in', { ...BODY, checkOut: '2030-01-30' }, 'checkOut'],
    ['check-out on the check-in day', { ...BODY, checkOut: BODY.checkIn }, 'checkOut'],
    ['a check-in in the past', { ...BODY, checkIn: '2029-12-01', checkOut: '2029-12-03' }, 'checkIn'],
    ['a stay longer than 30 nights', { ...BODY, checkOut: '2030-04-01' }, 'checkOut'],
    ['an unknown simulation behaviour', { ...BODY, simulate: { A: 'explode' } }, 'simulate'],
    ['a malformed search id', { ...BODY, searchId: 'bad id!' }, 'searchId'],
  ])('rejects %s with 400', async (_label, body, field) => {
    const service = fakeService();
    const res = await request(appWith(service)).post('/api/search-hotels').send(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_REQUEST');
    expect(res.body.error.message).toContain(field);
    expect(service.search).not.toHaveBeenCalled();
  });

  it('rejects a body that is not valid JSON', async () => {
    const res = await request(appWith())
      .post('/api/search-hotels')
      .set('content-type', 'application/json')
      .send('{"city": ');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Request body must be valid JSON');
  });

  it.each([
    ['ALL_SUPPLIERS_FAILED', 502],
    ['UNAVAILABLE', 503],
    ['TIMED_OUT', 504],
    ['DUPLICATE_SEARCH', 409],
    ['INTERNAL', 500],
  ] as const)('maps %s to HTTP %i with a readable message', async (code, status) => {
    const service = fakeService({ search: jest.fn().mockRejectedValue(new SearchError(code, `message for ${code}`)) });
    const res = await request(appWith(service)).post('/api/search-hotels').send(BODY);

    expect(res.status).toBe(status);
    expect(res.body.error).toEqual({ code, message: `message for ${code}` });
  });

  it('cancels the workflow when the client disconnects before the answer', async () => {
    let releaseSearch!: () => void;
    const service = fakeService();
    service.search.mockImplementation(
      () =>
        new Promise<HotelSearchResult>((_resolve, reject) => {
          releaseSearch = () => reject(new SearchError('CANCELLED', 'cancelled'));
        }),
    );
    const server = appWith(service).listen(0);
    const { port } = server.address() as AddressInfo;

    try {
      const req = http.request({ port, method: 'POST', path: '/api/search-hotels', headers: { 'content-type': 'application/json' } });
      req.on('error', () => undefined);
      req.end(JSON.stringify({ ...BODY, searchId: 'search-disconnect' }));

      await waitFor(() => service.search.mock.calls.length > 0);
      req.destroy(); // the browser aborts the request

      await waitFor(() => service.cancel.mock.calls.length > 0);
      expect(service.cancel).toHaveBeenCalledWith('search-disconnect');
      releaseSearch();
    } finally {
      server.close();
    }
  });

  it('does not cancel anything after a normal response', async () => {
    const service = fakeService();
    await request(appWith(service)).post('/api/search-hotels').send(BODY);
    expect(service.cancel).not.toHaveBeenCalled();
  });
});

describe('POST /api/search-hotels/:searchId/cancel', () => {
  it('asks the search service to cancel the workflow', async () => {
    const service = fakeService();
    const res = await request(appWith(service)).post('/api/search-hotels/search-0001/cancel');

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ searchId: 'search-0001', status: 'cancelling' });
    expect(service.cancel).toHaveBeenCalledWith('search-0001');
  });

  it('returns 404 for an unknown search', async () => {
    const service = fakeService({ cancel: jest.fn().mockRejectedValue(new SearchError('NOT_FOUND', 'No running search')) });
    const res = await request(appWith(service)).post('/api/search-hotels/nope-0000/cancel');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/search-hotels/:searchId/progress', () => {
  it('returns the live status of each supplier', async () => {
    const service = fakeService();
    const res = await request(appWith(service)).get('/api/search-hotels/search-0001/progress');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ searchId: 'search-0001', suppliers: { A: 'pending', B: 'ok' }, done: false });
    expect(service.progress).toHaveBeenCalledWith('search-0001');
  });

  it('returns 404 for an unknown search', async () => {
    const service = fakeService({ progress: jest.fn().mockRejectedValue(new SearchError('NOT_FOUND', 'No search')) });
    const res = await request(appWith(service)).get('/api/search-hotels/nope-0000/progress');
    expect(res.status).toBe(404);
  });
});

describe('other routes', () => {
  it('answers 503 for searches when no search service is configured', async () => {
    const res = await request(createApp({ now: NOW })).post('/api/search-hotels').send(BODY);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('UNAVAILABLE');
  });

  it('has a health check', async () => {
    expect((await request(appWith()).get('/health')).body).toEqual({ status: 'ok' });
  });

  it('returns JSON 404s', async () => {
    const res = await request(appWith()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('toSearchError()', () => {
  const workflowFailed = (cause: Error) =>
    new WorkflowFailedError('Workflow execution failed', cause, RetryState.NON_RETRYABLE_FAILURE);

  it('maps "all suppliers failed" to a friendly message', () => {
    const error = toSearchError(
      workflowFailed(ApplicationFailure.nonRetryable('Both suppliers failed', 'AllSuppliersFailed', [{ supplier: 'A' }])),
    );
    expect(error.code).toBe('ALL_SUPPLIERS_FAILED');
    expect(error.message).toBe('Both suppliers are unavailable right now. Please try again in a moment.');
    expect(error.details).toEqual([{ supplier: 'A' }]);
  });

  it('maps a cancelled workflow', () => {
    expect(toSearchError(workflowFailed(new CancelledFailure('cancelled'))).code).toBe('CANCELLED');
  });

  it('maps a duplicate search id', () => {
    expect(toSearchError(new WorkflowExecutionAlreadyStartedError('exists', 'id', 'type')).code).toBe('DUPLICATE_SEARCH');
  });

  it('treats anything else (e.g. Temporal not reachable) as unavailable', () => {
    expect(toSearchError(new Error('14 UNAVAILABLE: connection refused')).code).toBe('UNAVAILABLE');
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
