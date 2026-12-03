import { NO_HOTELS_MESSAGE, compareOffers, decide, hasValidPrice, rankOffers } from '../src/shared/compare';
import { Hotel, SupplierId, SupplierOutcome } from '../src/shared/types';

const ok = (supplier: SupplierId, hotels: Hotel[]): SupplierOutcome => ({ supplier, status: 'ok', hotels });
const empty = (supplier: SupplierId): SupplierOutcome => ({ supplier, status: 'empty', hotels: [] });
const failed = (supplier: SupplierId, error = 'HTTP 500'): SupplierOutcome => ({ supplier, status: 'failed', hotels: [], error });
const timedOut = (supplier: SupplierId): SupplierOutcome => ({
  supplier,
  status: 'timeout',
  hotels: [],
  error: 'No response within 5s',
});

const hotel = (hotelId: string, price: number, name = `Hotel ${hotelId}`): Hotel => ({ hotelId, name, price });

function bestOf(outcomes: SupplierOutcome[]) {
  const decision = decide(outcomes);
  if (decision.type !== 'result' || decision.result.status !== 'found') {
    throw new Error(`expected a hotel, got ${JSON.stringify(decision)}`);
  }
  return decision.result.best;
}

describe('decide() — basic scenarios', () => {
  it('returns Supplier A when A is cheaper', () => {
    expect(bestOf([ok('A', [hotel('H1', 100)]), ok('B', [hotel('H1', 120)])])).toEqual({
      hotelId: 'H1',
      name: 'Hotel H1',
      price: 100,
      supplier: 'A',
      savings: 20,
    });
  });

  it('returns Supplier B when B is cheaper', () => {
    expect(bestOf([ok('A', [hotel('H1', 150)]), ok('B', [hotel('H1', 99.99)])])).toMatchObject({
      price: 99.99,
      supplier: 'B',
      savings: 50.01,
    });
  });

  it('picks Supplier A deterministically when both have the same rate', () => {
    const a = ok('A', [hotel('H1', 100)]);
    const b = ok('B', [hotel('H1', 100)]);
    expect(bestOf([a, b])).toMatchObject({ supplier: 'A', savings: 0 });
    // The order the suppliers answered in must not matter.
    expect(bestOf([b, a]).supplier).toBe('A');
  });

  it('treats prices that are equal to the cent as a tie (no floating point surprises)', () => {
    expect(bestOf([ok('A', [hotel('H1', 0.1 + 0.2)]), ok('B', [hotel('H1', 0.3)])]).supplier).toBe('A');
  });

  it('returns Supplier B when A fails and B succeeds', () => {
    expect(decide([failed('A'), ok('B', [hotel('H1', 180)])])).toEqual({
      type: 'result',
      result: {
        status: 'found',
        best: { hotelId: 'H1', name: 'Hotel H1', price: 180, supplier: 'B' },
        offers: [{ hotelId: 'H1', name: 'Hotel H1', price: 180, supplier: 'B' }],
        suppliers: [
          { supplier: 'A', status: 'failed', hotelCount: 0, error: 'HTTP 500' },
          { supplier: 'B', status: 'ok', hotelCount: 1 },
        ],
      },
    });
  });

  it('reports an error when both suppliers fail', () => {
    expect(decide([failed('A'), failed('B')])).toEqual({
      type: 'all_failed',
      suppliers: [
        { supplier: 'A', status: 'failed', hotelCount: 0, error: 'HTTP 500' },
        { supplier: 'B', status: 'failed', hotelCount: 0, error: 'HTTP 500' },
      ],
    });
  });

  it('counts a timeout as a failure', () => {
    expect(decide([timedOut('A'), failed('B')]).type).toBe('all_failed');
    expect(bestOf([timedOut('A'), ok('B', [hotel('H1', 90)])]).supplier).toBe('B');
  });

  it('uses the available result when one supplier returns nothing', () => {
    expect(bestOf([empty('A'), ok('B', [hotel('H1', 200)])]).supplier).toBe('B');
    expect(bestOf([ok('A', [hotel('H1', 200)]), empty('B')]).supplier).toBe('A');
  });

  it('returns "No hotels found" when both suppliers return empty lists', () => {
    expect(decide([empty('A'), empty('B')])).toEqual({
      type: 'result',
      result: {
        status: 'no_hotels',
        message: NO_HOTELS_MESSAGE,
        suppliers: [
          { supplier: 'A', status: 'empty', hotelCount: 0 },
          { supplier: 'B', status: 'empty', hotelCount: 0 },
        ],
      },
    });
  });

  it('returns "No hotels found" (not an error) when one supplier is empty and the other fails', () => {
    expect(decide([empty('A'), failed('B')])).toMatchObject({ type: 'result', result: { status: 'no_hotels' } });
  });
});

describe('rankOffers()', () => {
  it('keeps the cheapest supplier per hotel and sorts by price', () => {
    const offers = rankOffers([
      ok('A', [hotel('H1', 300), hotel('H2', 120), hotel('H3', 90)]),
      ok('B', [hotel('H1', 250), hotel('H2', 130)]),
    ]);

    expect(offers.map((o) => [o.hotelId, o.supplier, o.price])).toEqual([
      ['H3', 'A', 90],
      ['H2', 'A', 120],
      ['H1', 'B', 250],
    ]);
  });

  it('only reports savings when the other supplier also sold that hotel', () => {
    const offers = rankOffers([ok('A', [hotel('H1', 300), hotel('H3', 90)]), ok('B', [hotel('H1', 250.5)])]);

    expect(offers.find((o) => o.hotelId === 'H1')?.savings).toBe(49.5);
    expect(offers.find((o) => o.hotelId === 'H3')).not.toHaveProperty('savings');
  });

  it('measures savings against the other supplier, not a duplicate from the same one', () => {
    const offers = rankOffers([ok('A', [hotel('H1', 100), hotel('H1', 105)]), ok('B', [hotel('H1', 130)])]);
    expect(offers).toEqual([{ hotelId: 'H1', name: 'Hotel H1', price: 100, supplier: 'A', savings: 30 }]);
  });

  it('ignores hotels with a broken price so they can never win', () => {
    const offers = rankOffers([
      ok('A', [hotel('H1', 0), hotel('H2', -5), hotel('H3', Number.NaN)]),
      ok('B', [hotel('H1', 140)]),
    ]);
    expect(offers).toEqual([{ hotelId: 'H1', name: 'Hotel H1', price: 140, supplier: 'B' }]);
  });

  it('ignores suppliers that failed', () => {
    expect(rankOffers([failed('A'), ok('B', [hotel('H1', 10)])])).toHaveLength(1);
  });
});

describe('hasValidPrice()', () => {
  it.each([
    [100, true],
    [0.01, true],
    [0, false],
    [-1, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
  ])('price %p -> %p', (price, expected) => {
    expect(hasValidPrice(hotel('H1', price))).toBe(expected);
  });
});

describe('compareOffers()', () => {
  it('orders by price, then supplier, then hotel id', () => {
    const offers = [
      { hotelId: 'H2', name: 'x', price: 100, supplier: 'B' as const },
      { hotelId: 'H1', name: 'x', price: 100, supplier: 'B' as const },
      { hotelId: 'H9', name: 'x', price: 100, supplier: 'A' as const },
      { hotelId: 'H5', name: 'x', price: 50, supplier: 'B' as const },
    ];
    expect([...offers].sort(compareOffers).map((o) => `${o.supplier}:${o.hotelId}`)).toEqual([
      'B:H5',
      'A:H9',
      'B:H1',
      'B:H2',
    ]);
  });
});
