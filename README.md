# Hotel Rate Comparator

A small full-stack app that searches two hotel suppliers **in parallel** and returns the
**cheapest rate**. The search is orchestrated by a [Temporal](https://temporal.io) workflow, so
slow suppliers, failing suppliers, retries and user cancellation are handled reliably.

- **Frontend:** React + TypeScript (Vite)
- **Backend:** Node.js + TypeScript, Express, Temporal TypeScript SDK
- **Mock suppliers:** `/supplierA/hotels` and `/supplierB/hotels` (Express), able to simulate delays, timeouts, empty responses and server errors
- **Tests:** Jest (backend, including workflow tests on a real local Temporal server) and Vitest + Testing Library (frontend)

---

## How it works

```
 Browser (React, :5173)
    │  POST /api/search-hotels            { city, checkIn, checkOut, searchId }
    │  GET  /api/search-hotels/:id/progress   (live supplier status while loading)
    ▼
 Express API (:4000) ──── starts workflow "hotel-search-<searchId>" ────►  Temporal server (:7233)
    ▲                                                                         │
    │  cheapest offer / "No hotels found" / error                            ▼
    └─────────────────────────────────────────────────────────────  Temporal Worker
                                                                         │ hotelSearchWorkflow
                                                    ┌────────────────────┴────────────────────┐
                                                    ▼  (in parallel)                          ▼
                                          fetchSupplierAHotels                      fetchSupplierBHotels
                                                    │ HTTP                                    │ HTTP
                                                    ▼                                         ▼
                                          GET /supplierA/hotels                     GET /supplierB/hotels
```

`hotelSearchWorkflow` ([backend/src/temporal/workflows.ts](backend/src/temporal/workflows.ts)):

1. Calls Supplier A and Supplier B **in parallel** (two activities under `Promise.all`).
2. Gives each supplier a **5 second budget, retries included** (`CancellationScope.withTimeout`).
   If a supplier is still busy after 5s, its activity is **cancelled** and the workflow carries on
   with the other supplier's result.
3. Retries a failing supplier ([backend/src/temporal/policy.ts](backend/src/temporal/policy.ts)): **3 attempts**,
   250ms then 500ms backoff, so a supplier that fails twice and then answers still makes it inside the
   5s budget. HTTP 4xx and malformed payloads are not retried. HTTP 429 is retried after the supplier's
   `Retry-After` delay, capped at 2s.
4. Turns every supplier answer into an outcome (`ok`, `empty`, `failed` or `timeout`), so one bad
   supplier never fails the search.
5. Picks the cheapest offer ([backend/src/shared/compare.ts](backend/src/shared/compare.ts)):
   - lowest price wins (compared in whole cents, so floating point noise cannot decide)
   - **equal price → Supplier A**, deterministically, whatever order the suppliers answered in
   - prices that are zero, negative or not a number are ignored
   - each winning offer carries `savings`: how much cheaper it is than the other supplier for the same hotel
   - if neither supplier answered → the workflow fails with `AllSuppliersFailed` (the API returns `502`)
   - if suppliers answered but had no hotels → `"No hotels found"`
6. Exposes a `progress` query, so the status of each supplier can be read while the search runs.
7. If the workflow is **cancelled** (the user pressed Cancel or closed the tab), both supplier
   activities are cancelled and the workflow ends in the `Cancelled` state.

Activities ([backend/src/temporal/activities.ts](backend/src/temporal/activities.ts)) heartbeat while
waiting on HTTP and pass Temporal's cancellation `AbortSignal` to `fetch`, so a cancelled activity
really stops its HTTP request.

---

## Prerequisites

- **Node.js 20.19+** (22 recommended, see `.nvmrc`)
- **Temporal CLI** (runs a local Temporal server):
  - macOS: `brew install temporal`
  - Linux / macOS: `curl -sSf https://temporal.download/cli.sh | sh`
  - Windows / other: see <https://docs.temporal.io/cli#install>

## Setup

```bash
npm install
```

## Running the app

Use four terminals (all commands from the repository root):

| What | Command | URL |
| --- | --- | --- |
| Temporal server | `npm run temporal` | gRPC `localhost:7233`, Web UI <http://localhost:8233> |
| Backend API + mock suppliers | `npm run api` | <http://localhost:4000> |
| Temporal Worker | `npm run worker` | – |
| Frontend | `npm run web` | <http://localhost:5173> |

Or start the Temporal server in one terminal and everything else in another:

```bash
npm run temporal
npm run dev        # api + worker + web together
```

Open <http://localhost:5173>, enter a city (London, Paris, New York, Tokyo, Mumbai, Bangalore or
Hyderabad) and dates, and press **Search**. While it runs, the page shows which supplier has answered.
Open **"Simulate supplier behaviour (demo)"** to make either supplier slow, very slow (over 5s), empty,
failing or flaky, and follow each run in the Temporal Web UI at <http://localhost:8233>.

### Production build

```bash
npm run build
npm run start:api      # node backend/dist/server/index.js
npm run start:worker   # node backend/dist/temporal/worker.js
# frontend/dist is a static site; serve it and forward /api to the API
# (for a quick look: npm run preview -w frontend)
```

### Configuration

| Variable | Default | Used by |
| --- | --- | --- |
| `PORT` | `4000` | API |
| `TEMPORAL_ADDRESS` | `localhost:7233` | API, worker |
| `TEMPORAL_NAMESPACE` | `default` | API, worker |
| `TEMPORAL_TASK_QUEUE` | `hotel-search` | API, worker |
| `SUPPLIER_BASE_URL` | `http://localhost:4000` | worker (where the supplier APIs live) |
| `ALLOW_SIMULATION` | `true` | API (set `false` to reject the `simulate` field) |
| `SUPPLIER_A_BEHAVIOR`, `SUPPLIER_B_BEHAVIOR` | `normal` | API (default behaviour of each mock supplier, e.g. `random`) |
| `VITE_API_URL` | `http://localhost:4000` | Vite dev server proxy |

---

## API

### `POST /api/search-hotels`

```json
{
  "city": "London",
  "checkIn": "2026-12-10",
  "checkOut": "2026-12-12",
  "searchId": "optional-client-generated-id",
  "simulate": { "A": "timeout", "B": "flaky" }
}
```

`200`: a hotel was found.

```json
{
  "searchId": "3f6c…",
  "status": "found",
  "best": { "hotelId": "LON-004", "name": "Shoreditch Lofts", "price": 272.7, "supplier": "B", "savings": 8.1 },
  "offers": [{ "hotelId": "LON-004", "name": "Shoreditch Lofts", "price": 272.7, "supplier": "B", "savings": 8.1 }, "…"],
  "suppliers": [
    { "supplier": "A", "status": "ok", "hotelCount": 4 },
    { "supplier": "B", "status": "ok", "hotelCount": 4 }
  ]
}
```

`200`: nothing found, `{ "searchId": "…", "status": "no_hotels", "message": "No hotels found", "suppliers": […] }`.

Errors use one shape, `{ "error": { "code", "message", "details?" } }`:

| Status | Code | When |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | missing city, bad dates, check-out not after check-in, check-in in the past, stay over 30 nights, … |
| 502 | `ALL_SUPPLIERS_FAILED` | neither supplier answered (`details` has each supplier's status) |
| 499 | `CANCELLED` | the search was cancelled |
| 409 | `DUPLICATE_SEARCH` | a search with the same `searchId` is already running |
| 503 | `UNAVAILABLE` | Temporal is not reachable |
| 504 | `TIMED_OUT` | the workflow hit its 30s safety timeout (e.g. no worker running) |

### `GET /api/search-hotels/:searchId/progress`

Live status of each supplier: `{ "searchId": "…", "suppliers": { "A": "pending", "B": "ok" }, "done": false }`.
Each status is `pending`, `ok`, `empty`, `failed` or `timeout`.

### `POST /api/search-hotels/:searchId/cancel`

Cancels a running search (`202`). The API also cancels the workflow by itself when the browser drops
the search request.

### Mock suppliers: `GET /supplierA/hotels`, `GET /supplierB/hotels`

Query: `city`, `checkIn`, `checkOut`, optional `behavior`, optional `requestId`.
Returns `{ "supplier": "Supplier A", "hotels": [{ "hotelId", "name", "price" }] }`.
Both suppliers sell the same hotels (same `hotelId`) at different prices, so either can be cheaper.

| `behavior` | What the supplier does |
| --- | --- |
| `normal` (default) | answers straight away |
| `delay` | answers after 1.5s (inside the 5s budget) |
| `timeout` | answers after 8s (outside the 5s budget) |
| `empty` | `200` with an empty list |
| `error` | `500` |
| `flaky` | `500` for the first 2 calls of a `requestId`, then answers |
| `random` | one of the above, weighted towards `normal` |

---

## Tests

```bash
npm test                 # everything
npm run test:backend     # Jest: unit, activity, API, workflow and end-to-end tests
npm run test:frontend    # Vitest + Testing Library
npm run typecheck        # TypeScript, both packages
```

The workflow and end-to-end tests start a **real local Temporal server** through `@temporalio/testing`.
They use `temporal` from your `PATH` if it is installed (or the binary in `TEMPORAL_CLI_PATH`);
otherwise the SDK downloads it on the first run. The backend suite takes about 30 seconds, mostly
because the slow-supplier scenarios really wait 5 seconds. Set `TEST_LOG_LEVEL=INFO` to see what the
workflows and activities are doing.

### Scenario coverage

| Scenario | Expected | Where it is tested |
| --- | --- | --- |
| Supplier A cheaper | A's result | `compare.test.ts`, `workflow.test.ts` |
| Supplier B cheaper | B's result | `compare.test.ts`, `workflow.test.ts` |
| Both return the same rate | Supplier A (deterministic) | `compare.test.ts`, `workflow.test.ts` |
| A fails, B succeeds | B's result | `compare.test.ts`, `workflow.test.ts`, `integration.test.ts` |
| Both fail | error | `compare.test.ts`, `workflow.test.ts`, `integration.test.ts`, `api.test.ts`, `App.test.tsx` |
| One returns empty | the available result | `compare.test.ts`, `workflow.test.ts`, `integration.test.ts` |
| Both return empty | "No hotels found" | `compare.test.ts`, `workflow.test.ts`, `integration.test.ts`, `App.test.tsx` |
| One supplier takes > 5s | slow activity cancelled, the other result used | `workflow.test.ts`, `integration.test.ts` |
| Supplier A fails 2× before success | succeeds within the retry policy | `workflow.test.ts`, `integration.test.ts`, `activities.test.ts` |
| User cancels mid-way | workflow stops and ends as `Cancelled` | `workflow.test.ts`, `integration.test.ts`, `api.test.ts`, `App.test.tsx` |

### What each test file covers

- `backend/test/suppliers.test.ts`: the mock supplier endpoints and every simulated behaviour.
- `backend/test/compare.test.ts`: the "pick the cheapest" rules, ties, cents rounding, savings and invalid prices.
- `backend/test/activities.test.ts`: the HTTP activities. Covers which errors are retryable, `Retry-After` handling,
  payload validation, heartbeats and cancellation (`MockActivityEnvironment`), and runs against the real mock supplier server.
- `backend/test/workflow.test.ts`: the workflow on a real Temporal server with fake activities. Covers every scenario
  above plus retry limits, non-retryable errors, custom timeouts and the `progress` query.
- `backend/test/api.test.ts`: request validation, error-to-HTTP mapping, the cancel and progress endpoints, and
  cancelling when the client disconnects.
- `backend/test/integration.test.ts`: end-to-end through the real API, workflow, activities and supplier HTTP endpoints.
- `frontend/src/App.test.tsx`: the form, loading state, live progress, results and savings, "No hotels found",
  error messages, validation, Cancel and the simulation options.

---

## Project layout

```
backend/
  src/
    shared/       types + pure comparison logic (also bundled into the workflow)
    suppliers/    mock supplier APIs and their hotel catalogue
    temporal/     workflow, activities, retry policy, worker
    server/       Express app, request validation, Temporal-backed search service
  test/           Jest tests (+ helpers that start a local Temporal server)
frontend/
  src/            React app (form, results, API client) and its tests
```

---

## Assumptions

- `price` is the **total price of the stay** in USD (nightly rate × nights).
- Both suppliers use the **same `hotelId`s**, so the same hotel can be compared across them.
  The answer is the single cheapest offer (`best`), plus every hotel at its best price (`offers`).
- **Ties go to Supplier A.** After that, offers are ordered by `hotelId`, so the result never depends
  on which supplier answered first.
- The **5 second limit applies per supplier and includes retries**. A slower supplier is treated as
  `timeout`, the same way as a failure.
- If one supplier returns an empty list and the other fails, the answer is **"No hotels found"** rather
  than an error, because one supplier did answer. The supplier statuses are still returned and shown.
- Check-in may not be in the past (one day of grace for time zones), and stays are limited to 30 nights.

## Known limitations

- The search request **waits for the workflow result** (usually under a second, at most about 5s). That
  keeps the API simple; for longer searches the API would return the `searchId` straight away and the
  page would poll or stream the result.
- The mock suppliers run inside the API process to keep setup simple. The worker still calls them over
  HTTP, exactly as it would call real third-party APIs.
- The `simulate` field is a demo/testing aid and is accepted by default; turn it off with `ALLOW_SIMULATION=false`.
- The `flaky` behaviour counts failures in memory, so it resets when the API restarts.
- The progress view polls every 0.75s; a push channel (SSE/WebSocket) would be more efficient at scale.
- There is no authentication, rate limiting, caching or currency conversion.
- The local Temporal server started by `npm run temporal` keeps its data in memory only.
