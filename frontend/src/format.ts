import type { SupplierId, SupplierSummary } from './api';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export const formatPrice = (price: number): string => currency.format(price);

export const supplierName = (id: SupplierId): string => `Supplier ${id}`;

/** YYYY-MM-DD in the user's local time zone. */
export function isoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + days));
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000);
}

export function describeSupplier(summary: SupplierSummary): string {
  switch (summary.status) {
    case 'ok':
      return `${summary.hotelCount} hotel${summary.hotelCount === 1 ? '' : 's'}`;
    case 'empty':
      return 'no hotels';
    case 'timeout':
      return `timed out${summary.error ? ` (${summary.error})` : ''}`;
    case 'failed':
      return `failed${summary.error ? ` (${summary.error})` : ''}`;
  }
}
