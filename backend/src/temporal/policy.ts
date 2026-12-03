import type { RetryPolicy } from '@temporalio/common';

/** Each supplier gets this long (all retries included) before we stop waiting for it. */
export const DEFAULT_SUPPLIER_TIMEOUT_MS = 5_000;

/** Error types thrown by the activities that retrying cannot fix. */
export const NON_RETRYABLE_SUPPLIER_ERRORS = ['SupplierBadRequest', 'SupplierInvalidResponse'];

/**
 * Up to 3 attempts per supplier: 0ms, +250ms, +500ms. That fits comfortably inside
 * the 5 second supplier budget, so a supplier that fails twice and then answers is
 * still used.
 */
export const SUPPLIER_RETRY_POLICY: RetryPolicy = {
  initialInterval: '250ms',
  backoffCoefficient: 2,
  maximumInterval: '2s',
  maximumAttempts: 3,
  nonRetryableErrorTypes: NON_RETRYABLE_SUPPLIER_ERRORS,
};

/** Never wait longer than this for a supplier's Retry-After hint; the 5s budget would run out. */
export const MAX_RETRY_AFTER_MS = 2_000;

/** Fails the whole search when neither supplier gave us an answer. */
export const ALL_SUPPLIERS_FAILED = 'AllSuppliersFailed';

export const workflowIdFor = (searchId: string): string => `hotel-search-${searchId}`;
