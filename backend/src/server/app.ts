import express from 'express';
import { SupplierId } from '../shared/types';
import { SupplierSimulationSettings, createSupplierRouter } from '../suppliers/router';

export interface AppOptions {
  suppliers?: Partial<Record<SupplierId, Partial<SupplierSimulationSettings>>>;
}

export function createApp(options: AppOptions = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Mock supplier APIs (they would be third-party services in real life).
  app.use('/supplierA', createSupplierRouter('A', options.suppliers?.A));
  app.use('/supplierB', createSupplierRouter('B', options.suppliers?.B));

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  return app;
}
