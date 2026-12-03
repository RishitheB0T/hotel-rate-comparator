import { randomUUID } from 'node:crypto';
import express, { NextFunction, Request, Response } from 'express';
import { SupplierId } from '../shared/types';
import { SupplierSimulationSettings, createSupplierRouter } from '../suppliers/router';
import { HotelSearchService, SearchError, SearchErrorCode } from './search-service';
import { searchRequestSchema } from './validation';

export interface AppOptions {
  /** Without one, the app only serves the mock suppliers and searches answer 503. */
  searchService?: HotelSearchService;
  /** Accept the `simulate` field from clients. */
  allowSimulation?: boolean;
  suppliers?: Partial<Record<SupplierId, Partial<SupplierSimulationSettings>>>;
  now?: () => Date;
}

const STATUS_BY_CODE: Record<SearchErrorCode, number> = {
  ALL_SUPPLIERS_FAILED: 502,
  CANCELLED: 499,
  TIMED_OUT: 504,
  DUPLICATE_SEARCH: 409,
  NOT_FOUND: 404,
  UNAVAILABLE: 503,
  INTERNAL: 500,
};

function sendError(res: Response, status: number, code: string, message: string, details?: unknown): void {
  res.status(status).json({ error: { code, message, ...(details === undefined ? {} : { details }) } });
}

const notConfigured = (): Promise<never> =>
  Promise.reject(new SearchError('UNAVAILABLE', 'Hotel search is not configured on this server'));

const unavailableSearchService: HotelSearchService = {
  search: notConfigured,
  cancel: notConfigured,
  progress: notConfigured,
};

export function createApp(options: AppOptions = {}) {
  const { searchService = unavailableSearchService, allowSimulation = true } = options;
  const schema = searchRequestSchema(options.now);
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Mock supplier APIs (they would be third-party services in real life).
  app.use('/supplierA', createSupplierRouter('A', options.suppliers?.A));
  app.use('/supplierB', createSupplierRouter('B', options.suppliers?.B));

  app.post('/api/search-hotels', async (req: Request, res: Response) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue.path.join('.');
      sendError(res, 400, 'INVALID_REQUEST', field ? `${field}: ${issue.message}` : issue.message, parsed.error.issues);
      return;
    }

    const { searchId = randomUUID(), simulate, ...params } = parsed.data;
    if (simulate && !allowSimulation) {
      sendError(res, 400, 'INVALID_REQUEST', 'Supplier simulation is disabled on this server');
      return;
    }

    // If the browser goes away before we answer (user cancelled, tab closed), stop the workflow.
    res.on('close', () => {
      if (!res.writableFinished) {
        searchService.cancel(searchId).catch(() => undefined);
      }
    });

    try {
      const result = await searchService.search(searchId, { ...params, simulate });
      if (!res.destroyed) res.json({ searchId, ...result });
    } catch (err) {
      if (res.destroyed) return;
      const error = err instanceof SearchError ? err : new SearchError('INTERNAL', 'The search failed unexpectedly');
      sendError(res, STATUS_BY_CODE[error.code], error.code, error.message, error.details);
    }
  });

  app.post('/api/search-hotels/:searchId/cancel', async (req: Request, res: Response) => {
    try {
      await searchService.cancel(String(req.params.searchId));
      res.status(202).json({ searchId: req.params.searchId, status: 'cancelling' });
    } catch (err) {
      const error = err instanceof SearchError ? err : new SearchError('INTERNAL', 'Could not cancel the search');
      sendError(res, STATUS_BY_CODE[error.code], error.code, error.message);
    }
  });

  app.get('/api/search-hotels/:searchId/progress', async (req: Request, res: Response) => {
    try {
      res.json({ searchId: req.params.searchId, ...(await searchService.progress(String(req.params.searchId))) });
    } catch (err) {
      const error = err instanceof SearchError ? err : new SearchError('INTERNAL', 'Could not read the search progress');
      sendError(res, STATUS_BY_CODE[error.code], error.code, error.message);
    }
  });

  app.use((_req, res) => sendError(res, 404, 'NOT_FOUND', 'Route not found'));

  // Malformed JSON bodies and anything else unexpected.
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.parse.failed') {
      sendError(res, 400, 'INVALID_REQUEST', 'Request body must be valid JSON');
      return;
    }
    console.error(err);
    sendError(res, err.status ?? 500, 'INTERNAL', 'Something went wrong');
  });

  return app;
}
