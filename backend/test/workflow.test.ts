/**
 * Workflow tests: the real workflow runs on a local Temporal server, while the
 * supplier activities are replaced with small fakes so each scenario is exact.
 */
import { randomUUID } from 'node:crypto';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { CancelledFailure, WorkflowFailedError } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { Hotel, HotelSearchInput, HotelSearchResult, SearchProgress } from '../src/shared/types';
import type { SupplierActivities } from '../src/temporal/activities';
import type { hotelSearchWorkflow } from '../src/temporal/workflows';
import { createTestEnv, sleep, workflowBundle } from './helpers/temporal';

const INPUT: HotelSearchInput = { city: 'London', checkIn: '2030-06-01', checkOut: '2030-06-03' };

const hotel = (hotelId: string, price: number): Hotel => ({ hotelId, name: `Hotel ${hotelId}`, price });

/** Fake supplier that records how it was called. */
interface FakeSupplier {
  (): Promise<Hotel[]>;
  attempts: number;
  /** Resolves when the activity notices it was cancelled. */
  cancelled: Promise<void>;
  wasCancelled: boolean;
}

function fakeSupplier(behaviour: (attempt: number) => Promise<Hotel[]>): FakeSupplier {
  let markCancelled!: () => void;
  const fake = (async () => {
    fake.attempts++;
    try {
      return await behaviour(Context.current().info.attempt);
    } catch (err) {
      if (err instanceof CancelledFailure) {
        fake.wasCancelled = true;
        markCancelled();
      }
      throw err;
    }
  }) as FakeSupplier;
  fake.attempts = 0;
  fake.wasCancelled = false;
  fake.cancelled = new Promise<void>((resolve) => (markCancelled = resolve));
  return fake;
}

const returns = (hotels: Hotel[]) => fakeSupplier(async () => hotels);
const failsWith = (message = 'HTTP 500') =>
  fakeSupplier(async () => {
    throw ApplicationFailure.retryable(message, 'SupplierServerError');
  });

/** Answers after `ms`, heartbeating like the real activity (needed to receive cancellation). */
const answersAfter = (ms: number, hotels: Hotel[]) =>
  fakeSupplier(async () => {
    const ctx = Context.current();
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      ctx.heartbeat();
      await ctx.sleep(100); // rejects with CancelledFailure once the cancellation arrives
    }
    return hotels;
  });

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  env = await createTestEnv();
});

afterAll(async () => {
  await env?.teardown();
});

async function startWorker(a: FakeSupplier, b: FakeSupplier) {
  const taskQueue = `hotel-search-test-${randomUUID()}`;
  const activities: SupplierActivities = { fetchSupplierAHotels: a, fetchSupplierBHotels: b };
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle: workflowBundle(),
    activities,
  });
  return { worker, taskQueue };
}

async function search(a: FakeSupplier, b: FakeSupplier, input: Partial<HotelSearchInput> = {}): Promise<HotelSearchResult> {
  const { worker, taskQueue } = await startWorker(a, b);
  return worker.runUntil(
    env.client.workflow.execute<typeof hotelSearchWorkflow>('hotelSearchWorkflow', {
      taskQueue,
      workflowId: `test-${randomUUID()}`,
      args: [{ ...INPUT, ...input }],
    }),
  );
}

async function searchError(a: FakeSupplier, b: FakeSupplier): Promise<WorkflowFailedError> {
  try {
    await search(a, b);
  } catch (err) {
    return err as WorkflowFailedError;
  }
  throw new Error('expected the workflow to fail');
}

function expectFound(result: HotelSearchResult) {
  if (result.status !== 'found') throw new Error(`expected a hotel, got ${JSON.stringify(result)}`);
  return result;
}

describe('hotelSearchWorkflow — basic scenarios', () => {
  it('Supplier A cheaper: returns A’s result', async () => {
    const result = expectFound(await search(returns([hotel('H1', 100)]), returns([hotel('H1', 140)])));
    expect(result.best).toEqual({ hotelId: 'H1', name: 'Hotel H1', price: 100, supplier: 'A', savings: 40 });
  });

  it('Supplier B cheaper: returns B’s result', async () => {
    const result = expectFound(await search(returns([hotel('H1', 210)]), returns([hotel('H2', 175.5)])));
    expect(result.best).toMatchObject({ hotelId: 'H2', price: 175.5, supplier: 'B' });
  });

  it('Both return the same rate: picks Supplier A', async () => {
    const result = expectFound(await search(returns([hotel('H1', 120)]), returns([hotel('H1', 120)])));
    expect(result.best.supplier).toBe('A');
  });

  it('Supplier A fails, B succeeds: returns B’s result', async () => {
    const a = failsWith('Supplier A returned HTTP 500');
    const result = expectFound(await search(a, returns([hotel('H1', 99)])));

    expect(result.best.supplier).toBe('B');
    expect(result.suppliers[0]).toEqual({
      supplier: 'A',
      status: 'failed',
      hotelCount: 0,
      error: 'Supplier A returned HTTP 500',
    });
    expect(a.attempts).toBe(3); // retried up to the retry policy limit first
  });

  it('Both fail: the workflow fails with an "all suppliers failed" error', async () => {
    const error = await searchError(failsWith(), failsWith());

    expect(error).toBeInstanceOf(WorkflowFailedError);
    expect(error.cause).toBeInstanceOf(ApplicationFailure);
    const cause = error.cause as ApplicationFailure;
    expect(cause.type).toBe('AllSuppliersFailed');
    expect(cause.message).toBe('Both suppliers failed to return hotel rates');
    expect(cause.details?.[0]).toEqual([
      { supplier: 'A', status: 'failed', hotelCount: 0, error: 'HTTP 500' },
      { supplier: 'B', status: 'failed', hotelCount: 0, error: 'HTTP 500' },
    ]);
  });

  it('One returns empty: uses the available result', async () => {
    const result = expectFound(await search(returns([]), returns([hotel('H1', 300)])));
    expect(result.best.supplier).toBe('B');
    expect(result.suppliers[0]).toMatchObject({ supplier: 'A', status: 'empty' });
  });

  it('Both return empty: returns "No hotels found"', async () => {
    const result = await search(returns([]), returns([]));
    expect(result).toEqual({
      status: 'no_hotels',
      message: 'No hotels found',
      suppliers: [
        { supplier: 'A', status: 'empty', hotelCount: 0 },
        { supplier: 'B', status: 'empty', hotelCount: 0 },
      ],
    });
  });

  it('compares the full lists and returns every hotel at its best price', async () => {
    const result = expectFound(
      await search(
        returns([hotel('H1', 300), hotel('H2', 120)]),
        returns([hotel('H1', 250), hotel('H2', 125), hotel('H3', 400)]),
      ),
    );
    expect(result.offers.map((o) => `${o.hotelId}:${o.supplier}:${o.price}`)).toEqual([
      'H2:A:120',
      'H1:B:250',
      'H3:B:400',
    ]);
  });
});

describe('hotelSearchWorkflow — advanced scenarios', () => {
  it('One supplier takes >5s: cancels the slow activity and proceeds with the other result', async () => {
    const slowA = answersAfter(8_000, [hotel('H1', 50)]); // would have been cheaper, but too late
    const b = returns([hotel('H1', 180)]);

    const started = Date.now();
    const result = expectFound(await search(slowA, b));
    const elapsed = Date.now() - started;

    expect(result.best).toMatchObject({ supplier: 'B', price: 180 });
    expect(result.suppliers[0]).toEqual({
      supplier: 'A',
      status: 'timeout',
      hotelCount: 0,
      error: 'No response within 5s',
    });
    expect(elapsed).toBeGreaterThanOrEqual(5_000);
    expect(elapsed).toBeLessThan(7_500); // did not wait the full 8 seconds
    await slowA.cancelled; // the slow activity was told to stop
    expect(slowA.wasCancelled).toBe(true);
  });

  it('Supplier A fails 2x before success: still succeeds within the retry policy', async () => {
    const flakyA = fakeSupplier(async (attempt) => {
      if (attempt <= 2) throw ApplicationFailure.retryable(`Supplier A returned HTTP 500 (attempt ${attempt})`);
      return [hotel('H1', 90)];
    });

    const result = expectFound(await search(flakyA, returns([hotel('H1', 110)])));

    expect(flakyA.attempts).toBe(3);
    expect(result.best).toMatchObject({ supplier: 'A', price: 90 });
    expect(result.suppliers[0]).toMatchObject({ supplier: 'A', status: 'ok' });
  });

  it('Supplier A fails more often than the retry policy allows: falls back to B', async () => {
    const a = fakeSupplier(async () => {
      throw ApplicationFailure.retryable('HTTP 500');
    });
    const result = expectFound(await search(a, returns([hotel('H1', 110)])));

    expect(a.attempts).toBe(3);
    expect(result.best.supplier).toBe('B');
  });

  it('does not retry errors that retrying cannot fix', async () => {
    const a = fakeSupplier(async () => {
      throw ApplicationFailure.nonRetryable('Supplier A rejected the request (HTTP 400)', 'SupplierBadRequest');
    });
    const result = expectFound(await search(a, returns([hotel('H1', 110)])));

    expect(a.attempts).toBe(1);
    expect(result.suppliers[0]).toMatchObject({ status: 'failed', error: 'Supplier A rejected the request (HTTP 400)' });
  });

  it('User cancels mid-way: both supplier calls are cancelled and the workflow ends as cancelled', async () => {
    const a = answersAfter(10_000, [hotel('H1', 100)]);
    const b = answersAfter(10_000, [hotel('H1', 120)]);
    const { worker, taskQueue } = await startWorker(a, b);

    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start<typeof hotelSearchWorkflow>('hotelSearchWorkflow', {
        taskQueue,
        workflowId: `test-${randomUUID()}`,
        args: [INPUT],
      });

      await sleep(1_000); // suppliers are busy
      const cancelledAt = Date.now();
      await handle.cancel();

      const error = await handle.result().then(
        () => {
          throw new Error('expected the workflow to be cancelled');
        },
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(WorkflowFailedError);
      expect((error as WorkflowFailedError).cause).toBeInstanceOf(CancelledFailure);
      expect(Date.now() - cancelledAt).toBeLessThan(2_000); // stopped promptly

      expect((await handle.describe()).status.name).toBe('CANCELLED');

      await Promise.all([a.cancelled, b.cancelled]);
      expect(a.wasCancelled && b.wasCancelled).toBe(true);
    });
  });

  it('reports live progress per supplier while the search runs', async () => {
    const slowA = answersAfter(2_000, [hotel('H1', 100)]);
    const { worker, taskQueue } = await startWorker(slowA, returns([hotel('H1', 120)]));

    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start<typeof hotelSearchWorkflow>('hotelSearchWorkflow', {
        taskQueue,
        workflowId: `test-${randomUUID()}`,
        args: [INPUT],
      });

      await sleep(1_000); // B has answered, A is still working
      expect(await handle.query<SearchProgress>('progress')).toEqual({
        suppliers: { A: 'pending', B: 'ok' },
        done: false,
      });

      await handle.result();
      expect(await handle.query('progress')).toEqual({ suppliers: { A: 'ok', B: 'ok' }, done: true });
    });
  });

  it('honours a custom supplier timeout', async () => {
    const slowA = answersAfter(3_000, [hotel('H1', 10)]);
    const result = expectFound(await search(slowA, returns([hotel('H1', 20)]), { supplierTimeoutMs: 1_000 }));

    expect(result.best.supplier).toBe('B');
    expect(result.suppliers[0]).toMatchObject({ status: 'timeout', error: 'No response within 1s' });
  });
});
