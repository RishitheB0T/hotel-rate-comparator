import {
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  TimeoutFailure,
  defineQuery,
  isCancellation,
  log,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import { decide } from '../shared/compare';
import type {
  Hotel,
  HotelSearchInput,
  HotelSearchResult,
  SearchProgress,
  SupplierId,
  SupplierOutcome,
} from '../shared/types';
import type { SupplierActivities } from './activities';
import { ALL_SUPPLIERS_FAILED, DEFAULT_SUPPLIER_TIMEOUT_MS, SUPPLIER_RETRY_POLICY } from './policy';

const { fetchSupplierAHotels, fetchSupplierBHotels } = proxyActivities<SupplierActivities>({
  // Upper bound for a single attempt; the overall per-supplier budget is enforced below.
  startToCloseTimeout: '5s',
  // Activities heartbeat while waiting on HTTP; that is how they learn they were cancelled.
  heartbeatTimeout: '2s',
  retry: SUPPLIER_RETRY_POLICY,
});

/** Ask a running search how far it has got. */
export const progressQuery = defineQuery<SearchProgress>('progress');

/**
 * Searches both suppliers in parallel and returns the cheapest offer.
 *
 * - each supplier gets `supplierTimeoutMs` (5s by default, retries included); a supplier
 *   that is still busy after that is cancelled and the other supplier's result is used
 * - errors and empty answers from one supplier are tolerated
 * - if neither supplier answers, the workflow fails with `AllSuppliersFailed`
 * - cancelling the workflow cancels both supplier calls and ends the workflow as cancelled
 */
export async function hotelSearchWorkflow(input: HotelSearchInput): Promise<HotelSearchResult> {
  const timeoutMs = input.supplierTimeoutMs ?? DEFAULT_SUPPLIER_TIMEOUT_MS;
  const params = { city: input.city, checkIn: input.checkIn, checkOut: input.checkOut };

  const progress: SearchProgress = { suppliers: { A: 'pending', B: 'pending' }, done: false };
  setHandler(progressQuery, () => progress);

  const track = async (outcome: Promise<SupplierOutcome>): Promise<SupplierOutcome> => {
    const result = await outcome;
    progress.suppliers[result.supplier] = result.status;
    return result;
  };

  try {
    const outcomes = await Promise.all([
      track(searchSupplier('A', () => fetchSupplierAHotels({ ...params, behavior: input.simulate?.A }), timeoutMs)),
      track(searchSupplier('B', () => fetchSupplierBHotels({ ...params, behavior: input.simulate?.B }), timeoutMs)),
    ]);

    const decision = decide(outcomes);
    if (decision.type === 'all_failed') {
      throw ApplicationFailure.nonRetryable(
        'Both suppliers failed to return hotel rates',
        ALL_SUPPLIERS_FAILED,
        decision.suppliers,
      );
    }

    log.info('Hotel search finished', { status: decision.result.status });
    return decision.result;
  } catch (err) {
    if (isCancellation(err)) {
      log.info('Hotel search cancelled by the user');
    }
    throw err;
  } finally {
    progress.done = true;
  }
}

/**
 * Calls one supplier and always resolves with an outcome (ok / empty / failed / timeout),
 * so one bad supplier never sinks the whole search. The only error it lets through is
 * the cancellation of the whole workflow.
 */
async function searchSupplier(
  supplier: SupplierId,
  call: () => Promise<Hotel[]>,
  timeoutMs: number,
): Promise<SupplierOutcome> {
  try {
    // If the timer wins, the scope is cancelled, which cancels the running activity.
    const hotels = await CancellationScope.withTimeout(timeoutMs, call);
    return { supplier, status: hotels.length > 0 ? 'ok' : 'empty', hotels };
  } catch (err) {
    // The whole search was cancelled (not just this supplier): stop here.
    if (CancellationScope.current().consideredCancelled) throw err;

    if (isCancellation(err) || (err instanceof ActivityFailure && err.cause instanceof TimeoutFailure)) {
      log.warn('Supplier timed out', { supplier, timeoutMs });
      return { supplier, status: 'timeout', hotels: [], error: `No response within ${timeoutMs / 1000}s` };
    }

    const message = err instanceof ActivityFailure && err.cause ? err.cause.message : (err as Error).message;
    log.warn('Supplier failed', { supplier, error: message });
    return { supplier, status: 'failed', hotels: [], error: message };
  }
}
