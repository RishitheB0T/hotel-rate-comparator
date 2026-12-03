import type { HotelOffer, SupplierId, SupplierSummary } from '../api';
import { describeSupplier, formatPrice, supplierName } from '../format';

const otherSupplier = (id: SupplierId): SupplierId => (id === 'A' ? 'B' : 'A');

export function SupplierStatusList({ suppliers }: { suppliers: SupplierSummary[] }) {
  if (suppliers.length === 0) return null;
  return (
    <ul className="supplier-status" aria-label="Supplier status">
      {suppliers.map((s) => (
        <li key={s.supplier} className={`status-${s.status}`}>
          <strong>{supplierName(s.supplier)}:</strong> {describeSupplier(s)}
        </li>
      ))}
    </ul>
  );
}

interface FoundProps {
  best: HotelOffer;
  offers: HotelOffer[];
  suppliers: SupplierSummary[];
  nights: number;
}

export function FoundResults({ best, offers, suppliers, nights }: FoundProps) {
  return (
    <section className="card result" aria-live="polite">
      <p className="eyebrow">Best rate</p>
      <h2 data-testid="best-hotel">{best.name}</h2>
      <p className="price">
        <span data-testid="best-price">{formatPrice(best.price)}</span>
        <span className="muted">
          {' '}
          total for {nights} night{nights === 1 ? '' : 's'}
        </span>
      </p>
      <p>
        via <strong data-testid="best-supplier">{supplierName(best.supplier)}</strong>
      </p>
      {best.savings !== undefined && (
        <p className="savings" data-testid="best-savings">
          {best.savings > 0
            ? `You save ${formatPrice(best.savings)} vs ${supplierName(otherSupplier(best.supplier))}`
            : `Same price at ${supplierName(otherSupplier(best.supplier))}`}
        </p>
      )}

      <SupplierStatusList suppliers={suppliers} />

      {offers.length > 1 && (
        <table className="offers">
          <caption>All hotels, at the cheapest available rate</caption>
          <thead>
            <tr>
              <th scope="col">Hotel</th>
              <th scope="col">Supplier</th>
              <th scope="col" className="num">
                Price
              </th>
              <th scope="col" className="num">
                You save
              </th>
            </tr>
          </thead>
          <tbody>
            {offers.map((offer) => (
              <tr key={offer.hotelId} className={offer.hotelId === best.hotelId ? 'best' : undefined}>
                <td>{offer.name}</td>
                <td>{supplierName(offer.supplier)}</td>
                <td className="num">{formatPrice(offer.price)}</td>
                <td className="num">{offer.savings ? formatPrice(offer.savings) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
