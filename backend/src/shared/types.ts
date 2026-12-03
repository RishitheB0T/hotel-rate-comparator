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

export interface SearchParams {
  city: string;
  /** ISO date, YYYY-MM-DD */
  checkIn: string;
  /** ISO date, YYYY-MM-DD */
  checkOut: string;
}

/**
 * Behaviours the mock suppliers can simulate. `normal` is what a healthy supplier does.
 */
export const SUPPLIER_BEHAVIORS = ['normal', 'delay', 'timeout', 'empty', 'error', 'flaky', 'random'] as const;
export type SupplierBehavior = (typeof SUPPLIER_BEHAVIORS)[number];

/** Input for a single supplier activity call. */
export interface SupplierRequest extends SearchParams {
  /** Ask the mock supplier to simulate a specific behaviour (demo/testing aid). */
  behavior?: SupplierBehavior;
}

/** A hotel together with the supplier offering that price. */
export interface HotelOffer extends Hotel {
  supplier: SupplierId;
  /**
   * How much cheaper this offer is than the other supplier's price for the same hotel.
   * Only set when the other supplier also offered this hotel (0 on a tie).
   */
  savings?: number;
}

export type SupplierStatus = 'ok' | 'empty' | 'failed' | 'timeout';

/** What happened when we asked one supplier. */
export interface SupplierOutcome {
  supplier: SupplierId;
  status: SupplierStatus;
  hotels: Hotel[];
  error?: string;
}

export interface SupplierSummary {
  supplier: SupplierId;
  status: SupplierStatus;
  hotelCount: number;
  error?: string;
}

export type HotelSearchResult =
  | {
      status: 'found';
      /** The cheapest offer across both suppliers. */
      best: HotelOffer;
      /** Every hotel at its cheapest price, sorted from cheapest to most expensive. */
      offers: HotelOffer[];
      suppliers: SupplierSummary[];
    }
  | {
      status: 'no_hotels';
      message: string;
      suppliers: SupplierSummary[];
    };

export type SimulationOptions = Partial<Record<SupplierId, SupplierBehavior>>;

/** Input of the hotel search workflow. */
export interface HotelSearchInput extends SearchParams {
  /** Ask the mock suppliers to simulate a specific behaviour. */
  simulate?: SimulationOptions;
  /** How long to wait for each supplier (including retries). Defaults to 5000ms. */
  supplierTimeoutMs?: number;
}

/** Live view of a running search, returned by the workflow's `progress` query. */
export interface SearchProgress {
  suppliers: Record<SupplierId, SupplierStatus | 'pending'>;
  done: boolean;
}
