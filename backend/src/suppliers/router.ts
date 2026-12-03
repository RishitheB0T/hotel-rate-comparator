import { Request, Response, Router } from 'express';
import { SUPPLIER_BEHAVIORS, SupplierBehavior, SupplierId, supplierLabel } from '../shared/types';
import { hotelsFor } from './catalog';

export interface SupplierSimulationSettings {
  /** Behaviour used when the request does not ask for one. */
  defaultBehavior: SupplierBehavior;
  /** `delay`: slow but still inside the 5s budget. */
  delayMs: number;
  /** `timeout`: slower than the 5s budget the workflow allows. */
  timeoutMs: number;
  /** `flaky`: how many calls fail (HTTP 500) before the supplier recovers. */
  flakyFailures: number;
  /** `random`: picks a behaviour with this function (overridable in tests). */
  random: () => number;
}

const DEFAULT_SETTINGS: SupplierSimulationSettings = {
  defaultBehavior: 'normal',
  delayMs: 1500,
  timeoutMs: 8000,
  flakyFailures: 2,
  random: Math.random,
};

/** Weighted pick used by the `random` behaviour: healthy most of the time. */
const RANDOM_BEHAVIORS: Array<[Exclude<SupplierBehavior, 'random' | 'flaky'>, number]> = [
  ['normal', 0.5],
  ['delay', 0.15],
  ['empty', 0.1],
  ['error', 0.15],
  ['timeout', 0.1],
];

function pickRandomBehavior(random: () => number): SupplierBehavior {
  let roll = random();
  for (const [behavior, weight] of RANDOM_BEHAVIORS) {
    if (roll < weight) return behavior;
    roll -= weight;
  }
  return 'normal';
}

const isBehavior = (value: unknown): value is SupplierBehavior =>
  typeof value === 'string' && (SUPPLIER_BEHAVIORS as readonly string[]).includes(value);

const queryString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/** Resolves after `ms`, or early (returning false) if the caller hangs up. */
function waitUnlessClientLeaves(ms: number, res: Response): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      res.off('close', onClose);
      resolve(true);
    }, ms);
    const onClose = () => {
      clearTimeout(timer);
      resolve(false);
    };
    res.once('close', onClose);
  });
}

/**
 * Mock supplier API: GET /hotels?city=&checkIn=&checkOut=[&behavior=][&requestId=]
 *
 * `behavior` lets a caller ask for a specific failure mode, and `requestId`
 * groups retries of the same search together (used by the `flaky` behaviour).
 */
export function createSupplierRouter(
  supplier: SupplierId,
  overrides: Partial<SupplierSimulationSettings> = {},
): Router {
  const settings = { ...DEFAULT_SETTINGS, ...overrides };
  const name = supplierLabel(supplier);
  const failuresSoFar = new Map<string, number>();
  const router = Router();

  router.get('/hotels', async (req: Request, res: Response) => {
    const city = queryString(req.query.city);
    const checkIn = queryString(req.query.checkIn);
    const checkOut = queryString(req.query.checkOut);

    if (!city || !checkIn || !checkOut) {
      res.status(400).json({ error: 'city, checkIn and checkOut query parameters are required' });
      return;
    }

    const requested = req.query.behavior;
    if (requested !== undefined && !isBehavior(requested)) {
      res.status(400).json({ error: `Unknown behavior "${String(requested)}"` });
      return;
    }

    let behavior: SupplierBehavior = requested ?? settings.defaultBehavior;
    if (behavior === 'random') behavior = pickRandomBehavior(settings.random);

    const respondWithHotels = () => {
      res.json({ supplier: name, hotels: hotelsFor(supplier, city, checkIn, checkOut) });
    };

    switch (behavior) {
      case 'empty':
        res.json({ supplier: name, hotels: [] });
        return;

      case 'error':
        res.status(500).json({ error: `${name} is temporarily unavailable` });
        return;

      case 'delay':
        if (await waitUnlessClientLeaves(settings.delayMs, res)) respondWithHotels();
        return;

      case 'timeout':
        if (await waitUnlessClientLeaves(settings.timeoutMs, res)) respondWithHotels();
        return;

      case 'flaky': {
        const key = queryString(req.query.requestId) ?? `${city}|${checkIn}|${checkOut}`;
        const failures = failuresSoFar.get(key) ?? 0;
        if (failures < settings.flakyFailures) {
          if (failuresSoFar.size > 10_000) failuresSoFar.clear(); // keep the mock's memory bounded
          failuresSoFar.set(key, failures + 1);
          res.status(500).json({ error: `${name} failed (attempt ${failures + 1})` });
          return;
        }
        failuresSoFar.delete(key);
        respondWithHotels();
        return;
      }

      default:
        respondWithHotels();
    }
  });

  return router;
}
