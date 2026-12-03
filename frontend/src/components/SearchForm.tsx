import { FormEvent, useState } from 'react';
import type { SupplierBehavior, SupplierId } from '../api';
import { addDays, isoDate } from '../format';

export interface SearchFormValues {
  city: string;
  checkIn: string;
  checkOut: string;
  simulate?: Partial<Record<SupplierId, SupplierBehavior>>;
}

interface Props {
  disabled: boolean;
  onSearch: (values: SearchFormValues) => void;
}

const CITIES = ['London', 'Paris', 'New York', 'Tokyo', 'Mumbai', 'Bangalore', 'Hyderabad'];

const BEHAVIORS: Array<{ value: SupplierBehavior; label: string }> = [
  { value: 'normal', label: 'Normal' },
  { value: 'delay', label: 'Slow (1.5s)' },
  { value: 'timeout', label: 'Very slow (8s, over the 5s limit)' },
  { value: 'empty', label: 'Empty response' },
  { value: 'error', label: 'Server error' },
  { value: 'flaky', label: 'Fails twice, then works' },
  { value: 'random', label: 'Random' },
];

export function SearchForm({ disabled, onSearch }: Props) {
  const today = isoDate(new Date());
  const [city, setCity] = useState('');
  const [checkIn, setCheckIn] = useState(addDays(today, 1));
  const [checkOut, setCheckOut] = useState(addDays(today, 3));
  const [behaviorA, setBehaviorA] = useState<SupplierBehavior>('normal');
  const [behaviorB, setBehaviorB] = useState<SupplierBehavior>('normal');
  const [formError, setFormError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();

    if (!city.trim() || !checkIn || !checkOut) {
      setFormError('Please fill in the city and both dates.');
      return;
    }
    if (checkOut <= checkIn) {
      setFormError('Check-out must be after check-in.');
      return;
    }
    setFormError(null);

    const simulate: SearchFormValues['simulate'] = {};
    if (behaviorA !== 'normal') simulate.A = behaviorA;
    if (behaviorB !== 'normal') simulate.B = behaviorB;

    onSearch({
      city: city.trim(),
      checkIn,
      checkOut,
      simulate: Object.keys(simulate).length > 0 ? simulate : undefined,
    });
  }

  return (
    <form className="card search-form" onSubmit={handleSubmit} noValidate>
      <div className="fields">
        <label>
          City
          <input
            name="city"
            list="cities"
            placeholder="e.g. London"
            value={city}
            onChange={(e) => setCity(e.target.value)}
            disabled={disabled}
            required
          />
          <datalist id="cities">
            {CITIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>

        <label>
          Check-in
          <input
            type="date"
            name="checkIn"
            min={today}
            value={checkIn}
            onChange={(e) => setCheckIn(e.target.value)}
            disabled={disabled}
            required
          />
        </label>

        <label>
          Check-out
          <input
            type="date"
            name="checkOut"
            min={checkIn ? addDays(checkIn, 1) : today}
            value={checkOut}
            onChange={(e) => setCheckOut(e.target.value)}
            disabled={disabled}
            required
          />
        </label>

        <button type="submit" className="primary" disabled={disabled}>
          Search
        </button>
      </div>

      {formError && (
        <p className="form-error" role="alert">
          {formError}
        </p>
      )}

      <details className="simulate">
        <summary>Simulate supplier behaviour (demo)</summary>
        <div className="fields">
          <label>
            Supplier A
            <select value={behaviorA} onChange={(e) => setBehaviorA(e.target.value as SupplierBehavior)} disabled={disabled}>
              {BEHAVIORS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Supplier B
            <select value={behaviorB} onChange={(e) => setBehaviorB(e.target.value as SupplierBehavior)} disabled={disabled}>
              {BEHAVIORS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
    </form>
  );
}
