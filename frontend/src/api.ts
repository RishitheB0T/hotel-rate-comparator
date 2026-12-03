/** Shapes returned by POST /api/search-hotels (mirrors backend/src/shared/types.ts). */

export type SupplierId = 'A' | 'B';
export type SupplierStatus = 'ok' | 'empty' | 'failed' | 'timeout';
export type SupplierBehavior = 'normal' | 'delay' | 'timeout' | 'empty' | 'error' | 'flaky' | 'random';

export interface HotelOffer {
  hotelId: string;
  name: string;
  price: number;
  supplier: SupplierId;
  /** How much cheaper than the other supplier's price for the same hotel. */
  savings?: number;
}

export interface SupplierSummary {
  supplier: SupplierId;
  status: SupplierStatus;
  hotelCount: number;
  error?: string;
}

export type SearchResponse = { searchId: string; suppliers: SupplierSummary[] } & (
  | { status: 'found'; best: HotelOffer; offers: HotelOffer[] }
  | { status: 'no_hotels'; message: string }
);

export interface SearchProgress {
  suppliers: Record<SupplierId, SupplierStatus | 'pending'>;
  done: boolean;
}

export interface SearchRequest {
  searchId: string;
  city: string;
  checkIn: string;
  checkOut: string;
  simulate?: Partial<Record<SupplierId, SupplierBehavior>>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const isAbortError = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

export async function searchHotels(body: SearchRequest, signal?: AbortSignal): Promise<SearchResponse> {
  let response: Response;
  try {
    response = await fetch('/api/search-hotels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    throw new ApiError('Could not reach the server. Please check your connection and try again.', 'NETWORK');
  }

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const error = payload?.error;
    throw new ApiError(
      error?.message ?? `Search failed (HTTP ${response.status}). Please try again.`,
      error?.code,
      response.status,
      error?.details,
    );
  }
  if (!payload) {
    throw new ApiError('The server sent an unexpected response. Please try again.');
  }
  return payload as SearchResponse;
}

/** Best effort: the server also cancels the workflow when the search request is aborted. */
export async function cancelSearch(searchId: string): Promise<void> {
  try {
    await fetch(`/api/search-hotels/${encodeURIComponent(searchId)}/cancel`, { method: 'POST' });
  } catch {
    // Nothing useful to tell the user; the aborted request already stops the search.
  }
}

/** Live status of each supplier. Returns null while the search has not started yet, or on any error. */
export async function getSearchProgress(searchId: string, signal?: AbortSignal): Promise<SearchProgress | null> {
  try {
    const response = await fetch(`/api/search-hotels/${encodeURIComponent(searchId)}/progress`, { signal });
    if (!response.ok) return null;
    return (await response.json()) as SearchProgress;
  } catch {
    return null;
  }
}

export function newSearchId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
