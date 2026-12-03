import {
  Hotel,
  HotelOffer,
  HotelSearchResult,
  SUPPLIER_IDS,
  SupplierOutcome,
  SupplierSummary,
} from './types';

export const NO_HOTELS_MESSAGE = 'No hotels found';

/**
 * Prices are compared in whole cents so that 0.1 + 0.2 style floating point
 * noise can never decide which supplier wins.
 */
const toCents = (price: number): number => Math.round(price * 100);

/** Supplier A wins ties, then B. */
const supplierRank = (offer: HotelOffer): number => SUPPLIER_IDS.indexOf(offer.supplier);

/** A price we can trust enough to compare: a real, positive number. */
export const hasValidPrice = (hotel: Hotel): boolean => Number.isFinite(hotel.price) && hotel.price > 0;

/**
 * Total ordering used everywhere we pick a "best" offer:
 * 1. lower price first
 * 2. on equal price, Supplier A before Supplier B
 * 3. finally by hotelId, so the order never depends on response order
 */
export function compareOffers(a: HotelOffer, b: HotelOffer): number {
  const byPrice = toCents(a.price) - toCents(b.price);
  if (byPrice !== 0) return byPrice;

  const bySupplier = supplierRank(a) - supplierRank(b);
  if (bySupplier !== 0) return bySupplier;

  if (a.hotelId === b.hotelId) return 0;
  return a.hotelId < b.hotelId ? -1 : 1;
}

/**
 * Merges the hotels from every supplier that answered, keeps the cheapest offer
 * per hotel and sorts the result from cheapest to most expensive.
 *
 * When the other supplier also sells the winning hotel, the offer carries
 * `savings`: how much the user saves compared to that supplier.
 */
export function rankOffers(outcomes: SupplierOutcome[]): HotelOffer[] {
  const offersPerHotel = new Map<string, HotelOffer[]>();

  for (const outcome of outcomes) {
    if (outcome.status !== 'ok') continue;
    for (const hotel of outcome.hotels) {
      if (!hasValidPrice(hotel)) continue; // never let a broken price "win"
      const offers = offersPerHotel.get(hotel.hotelId) ?? [];
      offers.push({ hotelId: hotel.hotelId, name: hotel.name, price: hotel.price, supplier: outcome.supplier });
      offersPerHotel.set(hotel.hotelId, offers);
    }
  }

  const ranked: HotelOffer[] = [];
  for (const offers of offersPerHotel.values()) {
    offers.sort(compareOffers);
    const best = { ...offers[0] };
    const competitor = offers.find((offer) => offer.supplier !== best.supplier);
    if (competitor) {
      best.savings = (toCents(competitor.price) - toCents(best.price)) / 100;
    }
    ranked.push(best);
  }

  return ranked.sort(compareOffers);
}

export function summarize(outcome: SupplierOutcome): SupplierSummary {
  const summary: SupplierSummary = {
    supplier: outcome.supplier,
    status: outcome.status,
    hotelCount: outcome.hotels.length,
  };
  if (outcome.error) summary.error = outcome.error;
  return summary;
}

export type SearchDecision =
  | { type: 'result'; result: HotelSearchResult }
  | { type: 'all_failed'; suppliers: SupplierSummary[] };

/**
 * Turns the supplier outcomes into the final answer.
 *
 * - every supplier failed or timed out      -> all_failed (the workflow turns this into an error)
 * - at least one supplier answered, no hotel -> "No hotels found"
 * - otherwise                                -> the cheapest offer
 */
export function decide(outcomes: SupplierOutcome[]): SearchDecision {
  const suppliers = outcomes.map(summarize);
  const anySupplierAnswered = outcomes.some((o) => o.status === 'ok' || o.status === 'empty');

  if (!anySupplierAnswered) {
    return { type: 'all_failed', suppliers };
  }

  const offers = rankOffers(outcomes);
  if (offers.length === 0) {
    return { type: 'result', result: { status: 'no_hotels', message: NO_HOTELS_MESSAGE, suppliers } };
  }

  return { type: 'result', result: { status: 'found', best: offers[0], offers, suppliers } };
}
