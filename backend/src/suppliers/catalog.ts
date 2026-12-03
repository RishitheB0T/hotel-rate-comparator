import { Hotel, SupplierId } from '../shared/types';

interface CatalogHotel {
  hotelId: string;
  name: string;
  /** Typical nightly rate in USD before the supplier's own markup/discount. */
  nightlyRate: number;
}

/**
 * Both suppliers sell rooms in the same hotels (same hotelId), but each applies
 * its own pricing, so sometimes A is cheaper and sometimes B is.
 */
const CATALOG: Record<string, CatalogHotel[]> = {
  london: [
    { hotelId: 'LON-001', name: 'The Thames View', nightlyRate: 210 },
    { hotelId: 'LON-002', name: 'Covent Garden Inn', nightlyRate: 165 },
    { hotelId: 'LON-003', name: 'Kensington Park Hotel', nightlyRate: 240 },
    { hotelId: 'LON-004', name: 'Shoreditch Lofts', nightlyRate: 135 },
  ],
  paris: [
    { hotelId: 'PAR-001', name: 'Hotel Le Marais', nightlyRate: 190 },
    { hotelId: 'PAR-002', name: 'Montmartre Suites', nightlyRate: 150 },
    { hotelId: 'PAR-003', name: 'Rive Gauche Residence', nightlyRate: 225 },
  ],
  'new york': [
    { hotelId: 'NYC-001', name: 'Midtown Grand', nightlyRate: 280 },
    { hotelId: 'NYC-002', name: 'Brooklyn Bridge Hotel', nightlyRate: 215 },
    { hotelId: 'NYC-003', name: 'SoHo Boutique', nightlyRate: 260 },
    { hotelId: 'NYC-004', name: 'Harlem Heights Inn', nightlyRate: 145 },
  ],
  tokyo: [
    { hotelId: 'TYO-001', name: 'Shinjuku Skyline', nightlyRate: 175 },
    { hotelId: 'TYO-002', name: 'Asakusa Garden Ryokan', nightlyRate: 155 },
    { hotelId: 'TYO-003', name: 'Ginza Central', nightlyRate: 230 },
  ],
  mumbai: [
    { hotelId: 'BOM-001', name: 'Marine Drive Palace', nightlyRate: 140 },
    { hotelId: 'BOM-002', name: 'Bandra Bay Hotel', nightlyRate: 95 },
    { hotelId: 'BOM-003', name: 'Colaba Heritage', nightlyRate: 120 },
  ],
  bangalore: [
    { hotelId: 'BLR-001', name: 'MG Road Residency', nightlyRate: 85 },
    { hotelId: 'BLR-002', name: 'Indiranagar Suites', nightlyRate: 110 },
    { hotelId: 'BLR-003', name: 'Whitefield Tech Park Hotel', nightlyRate: 75 },
  ],
  hyderabad: [
    { hotelId: 'HYD-001', name: 'Hitech City Grand', nightlyRate: 90 },
    { hotelId: 'HYD-002', name: 'Banjara Hills Retreat', nightlyRate: 120 },
    { hotelId: 'HYD-003', name: 'Charminar Heritage Stay', nightlyRate: 70 },
  ],
};

export const SUPPORTED_CITIES = Object.keys(CATALOG);

const DAY_MS = 24 * 60 * 60 * 1000;

export function nightsBetween(checkIn: string, checkOut: string): number {
  const nights = Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / DAY_MS);
  return Number.isFinite(nights) && nights > 0 ? nights : 1;
}

/** Small deterministic string hash (FNV-1a) so prices are stable between calls. */
function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Each supplier prices a hotel somewhere between 8% below and 8% above the base rate. */
function supplierMultiplier(supplier: SupplierId, hotelId: string): number {
  return 0.92 + (hash(`${supplier}:${hotelId}`) % 17) / 100;
}

const roundToCents = (value: number): number => Math.round(value * 100) / 100;

export function hotelsFor(supplier: SupplierId, city: string, checkIn: string, checkOut: string): Hotel[] {
  const hotels = CATALOG[city.trim().toLowerCase()] ?? [];
  const nights = nightsBetween(checkIn, checkOut);

  return hotels.map((hotel) => ({
    hotelId: hotel.hotelId,
    name: hotel.name,
    price: roundToCents(hotel.nightlyRate * nights * supplierMultiplier(supplier, hotel.hotelId)),
  }));
}
