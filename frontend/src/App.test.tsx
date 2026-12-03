import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { SearchProgress, SearchResponse } from './api';

const FOUND: SearchResponse = {
  searchId: 'abc',
  status: 'found',
  best: { hotelId: 'LON-004', name: 'Shoreditch Lofts', price: 251.1, supplier: 'B', savings: 28.5 },
  offers: [
    { hotelId: 'LON-004', name: 'Shoreditch Lofts', price: 251.1, supplier: 'B', savings: 28.5 },
    { hotelId: 'LON-002', name: 'Covent Garden Inn', price: 310, supplier: 'A', savings: 4.2 },
    { hotelId: 'LON-009', name: 'Only At A', price: 400, supplier: 'A' },
  ],
  suppliers: [
    { supplier: 'A', status: 'ok', hotelCount: 4 },
    { supplier: 'B', status: 'ok', hotelCount: 4 },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * A fake server: each endpoint has its own handler, so progress polling
 * can never "use up" the response meant for the search request.
 */
let routes: {
  search: (init: RequestInit) => Promise<Response>;
  cancel: () => Promise<Response>;
  progress: () => Promise<Response>;
};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  routes = {
    search: () => Promise.resolve(json(FOUND)),
    cancel: () => Promise.resolve(json({ status: 'cancelling' }, 202)),
    progress: () => Promise.resolve(json({ error: { code: 'NOT_FOUND' } }, 404)),
  };
  fetchMock = vi.fn((url: string, init: RequestInit = {}) => {
    if (url === '/api/search-hotels') return routes.search(init);
    if (url.endsWith('/cancel')) return routes.cancel();
    if (url.endsWith('/progress')) return routes.progress();
    return Promise.reject(new Error(`unexpected request to ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const searchCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/search-hotels');

async function fillAndSubmit(city = 'London') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('City'), city);
  await user.click(screen.getByRole('button', { name: 'Search' }));
  return user;
}

/** Makes the search request hang until we answer it, so we can look at the loading state. */
function pendingSearch() {
  let resolve!: (response: Response) => void;
  routes.search = (init) =>
    new Promise<Response>((res, reject) => {
      resolve = res;
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  return (response: Response) => resolve(response);
}

describe('App', () => {
  it('shows the search form', () => {
    render(<App />);
    expect(screen.getByLabelText('City')).toBeInTheDocument();
    expect(screen.getByLabelText('Check-in')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Check-out')).toHaveAttribute('type', 'date');
  });

  it('shows a loading state, then the best hotel with price, supplier and savings', async () => {
    const respond = pendingSearch();
    render(<App />);
    await fillAndSubmit();

    expect(screen.getByRole('status')).toHaveTextContent('Comparing rates from Supplier A and Supplier B');
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();

    respond(json(FOUND));

    expect(await screen.findByTestId('best-hotel')).toHaveTextContent('Shoreditch Lofts');
    expect(screen.getByTestId('best-price')).toHaveTextContent('$251.10');
    expect(screen.getByTestId('best-supplier')).toHaveTextContent('Supplier B');
    expect(screen.getByTestId('best-savings')).toHaveTextContent('You save $28.50 vs Supplier A');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Covent Garden Inn');
    expect(table).toHaveTextContent('$4.20');
  });

  it('says so when both suppliers have the same price', async () => {
    routes.search = () => Promise.resolve(json({ ...FOUND, best: { ...FOUND.best, supplier: 'A', savings: 0 } }));
    render(<App />);
    await fillAndSubmit();

    expect(await screen.findByTestId('best-savings')).toHaveTextContent('Same price at Supplier B');
  });

  it('shows live supplier progress while the search runs', async () => {
    pendingSearch();
    const progress: SearchProgress = { suppliers: { A: 'pending', B: 'ok' }, done: false };
    routes.progress = () => Promise.resolve(json({ searchId: 'abc', ...progress }));
    render(<App />);
    await fillAndSubmit();

    const list = await screen.findByRole('list', { name: 'Supplier progress' }, { timeout: 2_000 });
    expect(list).toHaveTextContent('Supplier A: waiting…');
    expect(list).toHaveTextContent('Supplier B: answered');

    const { searchId } = JSON.parse(String(searchCalls()[0][1].body));
    expect(fetchMock).toHaveBeenCalledWith(`/api/search-hotels/${searchId}/progress`, expect.anything());
  });

  it('keeps loading quietly if progress is not available yet', async () => {
    pendingSearch();
    render(<App />);
    await fillAndSubmit();

    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/progress'))).toBe(true), {
      timeout: 2_000,
    });
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Supplier progress' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('sends the search to the API', async () => {
    render(<App />);
    await fillAndSubmit('  Paris ');

    await screen.findByTestId('best-hotel');
    const [url, init] = searchCalls()[0];
    expect(url).toBe('/api/search-hotels');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ city: 'Paris', checkIn: expect.any(String), checkOut: expect.any(String) });
    expect(body.searchId).toEqual(expect.any(String));
    expect(body.simulate).toBeUndefined();
  });

  it('shows "No hotels found"', async () => {
    routes.search = () =>
      Promise.resolve(
        json({
          searchId: 'abc',
          status: 'no_hotels',
          message: 'No hotels found',
          suppliers: [
            { supplier: 'A', status: 'empty', hotelCount: 0 },
            { supplier: 'B', status: 'empty', hotelCount: 0 },
          ],
        }),
      );
    render(<App />);
    await fillAndSubmit('Atlantis');

    expect(await screen.findByRole('heading', { name: 'No hotels found' })).toBeInTheDocument();
  });

  it('shows a clear error message when both suppliers fail', async () => {
    routes.search = () =>
      Promise.resolve(
        json(
          {
            error: {
              code: 'ALL_SUPPLIERS_FAILED',
              message: 'Both suppliers are unavailable right now. Please try again in a moment.',
              details: [
                { supplier: 'A', status: 'failed', hotelCount: 0, error: 'Supplier A returned HTTP 500' },
                { supplier: 'B', status: 'timeout', hotelCount: 0, error: 'No response within 5s' },
              ],
            },
          },
          502,
        ),
      );
    render(<App />);
    await fillAndSubmit();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Both suppliers are unavailable right now');
    expect(alert).toHaveTextContent('Supplier A: failed (Supplier A returned HTTP 500)');
    expect(alert).toHaveTextContent('Supplier B: timed out (No response within 5s)');
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
  });

  it('shows an error when the server cannot be reached', async () => {
    routes.search = () => Promise.reject(new TypeError('Failed to fetch'));
    render(<App />);
    await fillAndSubmit();

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server');
  });

  it('shows the status code when the error response is not JSON', async () => {
    routes.search = () => Promise.resolve(new Response('Bad gateway', { status: 502 }));
    render(<App />);
    await fillAndSubmit();

    expect(await screen.findByRole('alert')).toHaveTextContent('Search failed (HTTP 502)');
  });

  it('validates that check-out is after check-in without calling the API', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByLabelText('City'), 'London');
    const checkIn = screen.getByLabelText<HTMLInputElement>('Check-in').value;
    await user.clear(screen.getByLabelText('Check-out'));
    await user.type(screen.getByLabelText('Check-out'), checkIn);
    await user.click(screen.getByRole('button', { name: 'Search' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Check-out must be after check-in.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a city', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Search' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Please fill in the city and both dates.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets the user cancel a search in progress', async () => {
    pendingSearch();
    render(<App />);
    const user = await fillAndSubmit();

    const searchInit = searchCalls()[0][1] as RequestInit;
    const { searchId } = JSON.parse(String(searchInit.body));

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Search cancelled.')).toBeInTheDocument();
    expect(searchInit.signal?.aborted).toBe(true);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(`/api/search-hotels/${searchId}/cancel`, { method: 'POST' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
  });

  it('sends the chosen supplier simulation', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByText('Simulate supplier behaviour (demo)'));
    await user.selectOptions(screen.getByLabelText('Supplier A'), 'timeout');
    await user.selectOptions(screen.getByLabelText('Supplier B'), 'flaky');
    await fillAndSubmit();

    await screen.findByTestId('best-hotel');
    expect(JSON.parse(searchCalls()[0][1].body).simulate).toEqual({ A: 'timeout', B: 'flaky' });
  });
});
