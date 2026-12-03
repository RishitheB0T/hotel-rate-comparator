/**
 * End-to-end through the real pieces: HTTP API -> Temporal workflow -> activities ->
 * mock supplier HTTP endpoints. Only the timings of the mock suppliers are shortened.
 */
import { randomUUID } from 'node:crypto';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import request from 'supertest';
import { createApp } from '../src/server/app';
import { TemporalHotelSearchService } from '../src/server/search-service';
import { rankOffers } from '../src/shared/compare';
import { hotelsFor } from '../src/suppliers/catalog';
import { createActivities } from '../src/temporal/activities';
import { createTestEnv, sleep, workflowBundle } from './helpers/temporal';

const isoDaysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const SEARCH = { city: 'London', checkIn: isoDaysFromNow(30), checkOut: isoDaysFromNow(32) };

let env: TestWorkflowEnvironment;
let server: Server;
let worker: Worker;
let workerRunning: Promise<void>;

beforeAll(async () => {
  env = await createTestEnv();
  const taskQueue = `integration-${randomUUID()}`;

  const app = createApp({
    searchService: new TemporalHotelSearchService(env.client, taskQueue),
    // Same behaviours as in production, just a shorter "delay". "timeout" stays above 5s.
    suppliers: { A: { delayMs: 300, timeoutMs: 8_000 }, B: { delayMs: 300, timeoutMs: 8_000 } },
  });
  server = app.listen(0);
  const { port } = server.address() as AddressInfo;

  worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle: workflowBundle(),
    activities: createActivities({ supplierBaseUrl: `http://127.0.0.1:${port}`, heartbeatIntervalMs: 200 }),
  });
  workerRunning = worker.run();
});

afterAll(async () => {
  worker?.shutdown();
  await workerRunning;
  server?.closeAllConnections();
  server?.close();
  await env?.teardown();
});

const search = (simulate?: Record<string, string>, body: Record<string, unknown> = SEARCH) =>
  request(server).post('/api/search-hotels').send({ ...body, simulate });

describe('hotel search end-to-end', () => {
  it('returns the cheapest hotel across both suppliers', async () => {
    const res = await search();

    const expected = rankOffers([
      { supplier: 'A', status: 'ok', hotels: hotelsFor('A', SEARCH.city, SEARCH.checkIn, SEARCH.checkOut) },
      { supplier: 'B', status: 'ok', hotels: hotelsFor('B', SEARCH.city, SEARCH.checkIn, SEARCH.checkOut) },
    ]);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('found');
    expect(res.body.best).toEqual(expected[0]);
    expect(res.body.best.savings).toBeGreaterThanOrEqual(0);
    expect(res.body.offers).toEqual(expected);
    expect(res.body.suppliers).toEqual([
      { supplier: 'A', status: 'ok', hotelCount: 4 },
      { supplier: 'B', status: 'ok', hotelCount: 4 },
    ]);
  });

  it('still answers when a supplier is slow but within the budget', async () => {
    const res = await search({ A: 'delay', B: 'delay' });
    expect(res.status).toBe(200);
    expect(res.body.suppliers.map((s: { status: string }) => s.status)).toEqual(['ok', 'ok']);
  });

  it('uses Supplier B when Supplier A keeps returning server errors', async () => {
    const res = await search({ A: 'error' });

    expect(res.status).toBe(200);
    expect(res.body.best.supplier).toBe('B');
    expect(res.body.suppliers[0]).toEqual({
      supplier: 'A',
      status: 'failed',
      hotelCount: 0,
      error: 'Supplier A returned HTTP 500',
    });
  });

  it('recovers from a supplier that fails twice before answering (retries)', async () => {
    const res = await search({ A: 'flaky', B: 'empty' });

    expect(res.status).toBe(200);
    expect(res.body.best.supplier).toBe('A');
    expect(res.body.suppliers[0]).toEqual({ supplier: 'A', status: 'ok', hotelCount: 4 });
  });

  it('gives up on a supplier that takes more than 5 seconds and uses the other one', async () => {
    const started = Date.now();
    const res = await search({ A: 'timeout' });
    const elapsed = Date.now() - started;

    expect(res.status).toBe(200);
    expect(res.body.best.supplier).toBe('B');
    expect(res.body.suppliers[0]).toMatchObject({ supplier: 'A', status: 'timeout' });
    expect(elapsed).toBeGreaterThanOrEqual(5_000);
    expect(elapsed).toBeLessThan(7_500);
  });

  it('returns an error when both suppliers fail', async () => {
    const res = await search({ A: 'error', B: 'error' });

    expect(res.status).toBe(502);
    expect(res.body.error).toMatchObject({
      code: 'ALL_SUPPLIERS_FAILED',
      message: 'Both suppliers are unavailable right now. Please try again in a moment.',
    });
  });

  it('returns "No hotels found" when both suppliers return nothing', async () => {
    const res = await search({ A: 'empty', B: 'empty' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'no_hotels', message: 'No hotels found' });
  });

  it('returns "No hotels found" for a city neither supplier covers', async () => {
    const res = await search(undefined, { ...SEARCH, city: 'Atlantis' });
    expect(res.body).toMatchObject({ status: 'no_hotels', message: 'No hotels found' });
  });

  it('shows live progress while a supplier is still working', async () => {
    const searchId = `progress-${randomUUID()}`;
    const pending = request(server)
      .post('/api/search-hotels')
      .send({ ...SEARCH, searchId, simulate: { A: 'timeout' } })
      .then((res) => res);

    await sleep(1_000);
    const progress = await request(server).get(`/api/search-hotels/${searchId}/progress`);
    expect(progress.status).toBe(200);
    expect(progress.body).toEqual({ searchId, suppliers: { A: 'pending', B: 'ok' }, done: false });

    expect((await pending).status).toBe(200);
    const finished = await request(server).get(`/api/search-hotels/${searchId}/progress`);
    expect(finished.body).toMatchObject({ suppliers: { A: 'timeout', B: 'ok' }, done: true });
  });

  it('stops the workflow when the user cancels the search', async () => {
    const searchId = `cancel-${randomUUID()}`;
    const pending = request(server)
      .post('/api/search-hotels')
      .send({ ...SEARCH, searchId, simulate: { A: 'timeout', B: 'timeout' } })
      .then((res) => res);

    await sleep(1_000);
    const started = Date.now();
    const cancel = await request(server).post(`/api/search-hotels/${searchId}/cancel`);
    expect(cancel.status).toBe(202);

    const res = await pending;
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe(499);
    expect(res.body.error.code).toBe('CANCELLED');

    const description = await env.client.workflow.getHandle(`hotel-search-${searchId}`).describe();
    expect(description.status.name).toBe('CANCELLED');
  });
});
