import { SUPPLIER_BEHAVIORS, SupplierBehavior } from './shared/types';

const env = process.env;

function supplierBehavior(value: string | undefined): SupplierBehavior {
  return value && (SUPPLIER_BEHAVIORS as readonly string[]).includes(value) ? (value as SupplierBehavior) : 'normal';
}

export const config = {
  port: Number(env.PORT ?? 4000),
  temporal: {
    address: env.TEMPORAL_ADDRESS ?? 'localhost:7233',
    namespace: env.TEMPORAL_NAMESPACE ?? 'default',
    taskQueue: env.TEMPORAL_TASK_QUEUE ?? 'hotel-search',
  },
  /** Where the worker's activities reach the (mock) supplier APIs. */
  supplierBaseUrl: env.SUPPLIER_BASE_URL ?? `http://localhost:${env.PORT ?? 4000}`,
  /** Allow API callers to pass `simulate` to force supplier behaviours (demo/testing aid). */
  allowSimulation: env.ALLOW_SIMULATION !== 'false',
  suppliers: {
    A: { defaultBehavior: supplierBehavior(env.SUPPLIER_A_BEHAVIOR) },
    B: { defaultBehavior: supplierBehavior(env.SUPPLIER_B_BEHAVIOR) },
  },
};
