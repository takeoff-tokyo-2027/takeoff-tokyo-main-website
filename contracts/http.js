import { z } from 'zod';

export const ErrorResponse = z.object({ error: z.string(), code: z.string().optional() });
export const SponsorSlug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
export const PublicInvoice = z.object({
  name: z.string(),
  slug: SponsorSlug,
  amount: z.int(),
  currency: z.enum(['JPY', 'USD', 'EUR']),
  perks: z.array(z.string()),
  status: z.enum(['pending', 'processing', 'paid', 'needs_review']),
  attempt_status: z
    .enum(['pending', 'processing', 'paid', 'failed', 'expired', 'needs_review'])
    .nullable()
    .optional(),
});
export const SponsorCheckout = z.object({
  name: z.string().max(200).regex(/\S/).trim(),
  email: z
    .string()
    .max(254)
    .regex(/^\s*[^\s@]+@[^\s@]+\.[^\s@]+\s*$/)
    .trim()
    .toLowerCase(),
});
export const CheckoutLink = z.object({ url: z.string() });
