import { ApplicationFailure, Context } from '@temporalio/activity';
import { z } from 'zod';
import { Hotel, SupplierId, SupplierRequest, supplierLabel } from '../shared/types';
import { MAX_RETRY_AFTER_MS } from './policy';

export interface ActivityDeps {
  /** Base URL of the supplier APIs, e.g. http://localhost:4000 */
  supplierBaseUrl: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
  /** How often to heartbeat while waiting for a supplier. Heartbeats are how cancellation reaches us. */
  heartbeatIntervalMs?: number;
}

const supplierResponseSchema = z.object({
  hotels: z.array(
    z.object({
      hotelId: z.string().min(1),
      name: z.string().min(1),
      price: z.number().positive().finite(),
    }),
  ),
});

function supplierUrl(baseUrl: string, supplier: SupplierId, request: SupplierRequest, requestId: string): URL {
  const url = new URL(`/supplier${supplier}/hotels`, baseUrl);
  url.searchParams.set('city', request.city);
  url.searchParams.set('checkIn', request.checkIn);
  url.searchParams.set('checkOut', request.checkOut);
  url.searchParams.set('requestId', requestId);
  if (request.behavior) url.searchParams.set('behavior', request.behavior);
  return url;
}

/**
 * Reads a Retry-After header (seconds or an HTTP date) and caps it, so a supplier
 * cannot make us wait past our own time budget.
 */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

async function readJson(response: Response, name: string): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw ApplicationFailure.nonRetryable(`${name} returned a response that is not JSON`, 'SupplierInvalidResponse');
  }
}

export function createActivities(deps: ActivityDeps) {
  const doFetch = deps.fetch ?? fetch;
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? 500;

  async function fetchHotels(supplier: SupplierId, request: SupplierRequest): Promise<Hotel[]> {
    const ctx = Context.current();
    const name = supplierLabel(supplier);
    // Retries of the same search share a requestId, so the mock "flaky" supplier can count them.
    const requestId = ctx.info.workflowExecution?.workflowId ?? ctx.info.activityId;
    const url = supplierUrl(deps.supplierBaseUrl, supplier, request, requestId);

    ctx.log.info('Calling supplier', { supplier: name, attempt: ctx.info.attempt });

    const heartbeat = setInterval(() => ctx.heartbeat(), heartbeatIntervalMs);
    try {
      // The signal aborts the HTTP call when the workflow cancels this activity
      // (slow supplier, or the user cancelling the search).
      const response = await doFetch(url, { signal: ctx.cancellationSignal });

      if (response.status === 204) return [];

      if (response.status === 429) {
        // Rate limited: temporary, so retry, and respect how long the supplier asked us to wait.
        throw ApplicationFailure.create({
          message: `${name} is rate limiting requests (HTTP 429)`,
          type: 'SupplierRateLimited',
          nextRetryDelay: retryAfterMs(response.headers.get('retry-after')),
        });
      }
      if (response.status >= 500) {
        throw ApplicationFailure.retryable(`${name} returned HTTP ${response.status}`, 'SupplierServerError');
      }
      if (!response.ok) {
        throw ApplicationFailure.nonRetryable(`${name} rejected the request (HTTP ${response.status})`, 'SupplierBadRequest');
      }

      const parsed = supplierResponseSchema.safeParse(await readJson(response, name));
      if (!parsed.success) {
        throw ApplicationFailure.nonRetryable(`${name} returned an unexpected payload`, 'SupplierInvalidResponse');
      }
      return parsed.data.hotels;
    } finally {
      clearInterval(heartbeat);
    }
  }

  return {
    fetchSupplierAHotels: (request: SupplierRequest): Promise<Hotel[]> => fetchHotels('A', request),
    fetchSupplierBHotels: (request: SupplierRequest): Promise<Hotel[]> => fetchHotels('B', request),
  };
}

export type SupplierActivities = ReturnType<typeof createActivities>;
