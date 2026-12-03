import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  SearchProgress,
  SearchResponse,
  SupplierStatus,
  SupplierSummary,
  cancelSearch,
  getSearchProgress,
  newSearchId,
  searchHotels,
} from './api';
import { SearchForm, SearchFormValues } from './components/SearchForm';
import { FoundResults, SupplierStatusList } from './components/SearchResults';
import { nightsBetween, supplierName } from './format';

type State =
  | { kind: 'idle' }
  | { kind: 'loading'; searchId: string; startedAt: number }
  | { kind: 'done'; response: SearchResponse; nights: number }
  | { kind: 'error'; message: string; suppliers?: SupplierSummary[] }
  | { kind: 'cancelled' };

function supplierDetails(details: unknown): SupplierSummary[] | undefined {
  return Array.isArray(details) ? (details as SupplierSummary[]) : undefined;
}

export default function App() {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const controller = useRef<AbortController | null>(null);
  const currentSearch = useRef<string | null>(null);

  // Abort an in-flight search if the page goes away.
  useEffect(() => () => controller.current?.abort(), []);

  async function handleSearch(values: SearchFormValues) {
    controller.current?.abort();
    const abort = new AbortController();
    const searchId = newSearchId();
    controller.current = abort;
    currentSearch.current = searchId;
    setState({ kind: 'loading', searchId, startedAt: Date.now() });

    try {
      const response = await searchHotels({ searchId, ...values }, abort.signal);
      if (currentSearch.current !== searchId) return;
      setState({ kind: 'done', response, nights: nightsBetween(values.checkIn, values.checkOut) });
    } catch (err) {
      if (currentSearch.current !== searchId || abort.signal.aborted) return;
      if (err instanceof ApiError) {
        setState({ kind: 'error', message: err.message, suppliers: supplierDetails(err.details) });
      } else {
        setState({ kind: 'error', message: 'Something went wrong. Please try again.' });
      }
    } finally {
      if (controller.current === abort) controller.current = null;
    }
  }

  function handleCancel() {
    if (state.kind !== 'loading') return;
    currentSearch.current = null;
    controller.current?.abort();
    void cancelSearch(state.searchId);
    setState({ kind: 'cancelled' });
  }

  return (
    <main className="container">
      <header>
        <h1>Hotel Rate Comparator</h1>
        <p className="muted">We ask Supplier A and Supplier B at the same time and show you the cheapest rate.</p>
      </header>

      <SearchForm disabled={state.kind === 'loading'} onSearch={handleSearch} />

      {state.kind === 'loading' && <Loading searchId={state.searchId} startedAt={state.startedAt} onCancel={handleCancel} />}

      {state.kind === 'done' && state.response.status === 'found' && (
        <FoundResults
          best={state.response.best}
          offers={state.response.offers}
          suppliers={state.response.suppliers}
          nights={state.nights}
        />
      )}

      {state.kind === 'done' && state.response.status === 'no_hotels' && (
        <section className="card notice" aria-live="polite">
          <h2>{state.response.message}</h2>
          <p className="muted">Try another city or different dates.</p>
          <SupplierStatusList suppliers={state.response.suppliers} />
        </section>
      )}

      {state.kind === 'error' && (
        <section className="card error" role="alert">
          <h2>Search failed</h2>
          <p>{state.message}</p>
          {state.suppliers && <SupplierStatusList suppliers={state.suppliers} />}
        </section>
      )}

      {state.kind === 'cancelled' && (
        <section className="card notice" aria-live="polite">
          <p>Search cancelled.</p>
        </section>
      )}
    </main>
  );
}

const PROGRESS_POLL_MS = 750;

const PROGRESS_LABELS: Record<SupplierStatus | 'pending', string> = {
  pending: 'waiting…',
  ok: 'answered',
  empty: 'no hotels',
  failed: 'failed',
  timeout: 'timed out',
};

function Loading({ searchId, startedAt, onCancel }: { searchId: string; startedAt: number; onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  const [progress, setProgress] = useState<SearchProgress | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 250);
    return () => clearInterval(timer);
  }, [startedAt]);

  // Ask the server which supplier has answered so far.
  useEffect(() => {
    const abort = new AbortController();
    const poll = async () => {
      const latest = await getSearchProgress(searchId, abort.signal);
      if (latest && !abort.signal.aborted) setProgress(latest);
    };
    const timer = setInterval(poll, PROGRESS_POLL_MS);
    return () => {
      clearInterval(timer);
      abort.abort();
    };
  }, [searchId]);

  return (
    <section className="card loading" role="status" aria-live="polite">
      <div className="loading-row">
        <span className="spinner" aria-hidden="true" />
        <span>
          Comparing rates from Supplier A and Supplier B… <span className="muted">{seconds}s</span>
        </span>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {progress && (
        <ul className="supplier-status" aria-label="Supplier progress">
          {(['A', 'B'] as const).map((id) => (
            <li key={id} className={`status-${progress.suppliers[id]}`}>
              <strong>{supplierName(id)}:</strong> {PROGRESS_LABELS[progress.suppliers[id]]}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
