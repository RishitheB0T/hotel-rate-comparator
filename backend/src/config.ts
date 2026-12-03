import { SUPPLIER_BEHAVIORS, SupplierBehavior } from './shared/types';

const env = process.env;

function supplierBehavior(value: string | undefined): SupplierBehavior {
  return value && (SUPPLIER_BEHAVIORS as readonly string[]).includes(value) ? (value as SupplierBehavior) : 'normal';
}

export const config = {
  port: Number(env.PORT ?? 4000),
  suppliers: {
    A: { defaultBehavior: supplierBehavior(env.SUPPLIER_A_BEHAVIOR) },
    B: { defaultBehavior: supplierBehavior(env.SUPPLIER_B_BEHAVIOR) },
  },
};
