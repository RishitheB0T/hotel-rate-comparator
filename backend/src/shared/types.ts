/**
 * Types shared across the backend. Keep this module free of runtime dependencies:
 * it will also be bundled into the Temporal workflow sandbox.
 */

export const SUPPLIER_IDS = ['A', 'B'] as const;
export type SupplierId = (typeof SUPPLIER_IDS)[number];

export const supplierLabel = (id: SupplierId): string => `Supplier ${id}`;

/** A hotel as returned by a supplier API. `price` is the total price of the stay in USD. */
export interface Hotel {
  hotelId: string;
  name: string;
  price: number;
}

/**
 * Behaviours the mock suppliers can simulate. `normal` is what a healthy supplier does.
 */
export const SUPPLIER_BEHAVIORS = ['normal', 'delay', 'timeout', 'empty', 'error', 'flaky', 'random'] as const;
export type SupplierBehavior = (typeof SUPPLIER_BEHAVIORS)[number];
