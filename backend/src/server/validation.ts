import { z } from 'zod';
import { SUPPLIER_BEHAVIORS } from '../shared/types';

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_NIGHTS = 30;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((value) => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value), {
    message: 'Not a real calendar date',
  });

const behavior = z.enum(SUPPLIER_BEHAVIORS);

export function searchRequestSchema(now: () => Date = () => new Date()) {
  return z
    .object({
      city: z.string().trim().min(2, 'Enter a city').max(80, 'City name is too long'),
      checkIn: isoDate,
      checkOut: isoDate,
      searchId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{8,64}$/, 'searchId must be 8-64 letters, digits, "-" or "_"')
        .optional(),
      simulate: z.object({ A: behavior.optional(), B: behavior.optional() }).strict().optional(),
    })
    .superRefine((value, ctx) => {
      const checkIn = Date.parse(value.checkIn);
      const checkOut = Date.parse(value.checkOut);
      if (Number.isNaN(checkIn) || Number.isNaN(checkOut)) return;

      // Allow "yesterday" in UTC so users ahead of UTC can still search for their today.
      const today = new Date(now().toISOString().slice(0, 10)).getTime();
      if (checkIn < today - DAY_MS) {
        ctx.addIssue({ code: 'custom', path: ['checkIn'], message: 'Check-in date is in the past' });
      }
      if (checkOut <= checkIn) {
        ctx.addIssue({ code: 'custom', path: ['checkOut'], message: 'Check-out must be after check-in' });
      } else if ((checkOut - checkIn) / DAY_MS > MAX_NIGHTS) {
        ctx.addIssue({ code: 'custom', path: ['checkOut'], message: `Stays are limited to ${MAX_NIGHTS} nights` });
      }
    });
}

export type SearchRequest = z.infer<ReturnType<typeof searchRequestSchema>>;
