import { z } from 'zod';

export const ErrorResponse = z.object({
  error: z.string(),
  code: z.string().optional(),
  details: z
    .object({
      field_errors: z.array(z.object({ path: z.string(), code: z.string() })).optional(),
      row: z.int().optional(),
      line: z.string().optional(),
      masked_email: z.string().optional(),
    })
    .optional(),
});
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

const identifier = z.uuid();
const keyed = { requestKey: identifier };
export const PublicTicketType = z.enum(['startup', 'investor']);
const answers = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())]),
);
const organization = z.object({
  mode: z.enum(['EXISTING', 'CREATE', 'JOIN']),
  id: identifier.optional(),
  name: z.string().max(200).optional(),
  kind: z.enum(['STARTUP', 'INVESTOR_FIRM', 'ANGEL']).optional(),
  website: z.string().max(2048).optional(),
});
const profile = {
  name: z.string().max(200).optional(),
  org: organization.optional(),
  org_answers: answers.optional(),
  answers: answers.optional(),
  consents: z.record(z.string(), z.boolean()).optional(),
  versions: z.record(z.string(), z.string()).optional(),
};
const assignment = z.object({
  email: z.string().max(254),
  name: z.string().max(200).optional(),
  suggested_org_name: z.string().max(200).optional(),
  prefill: answers.optional(),
});
const draft = z.object({
  ...profile,
  attending: z.boolean(),
  own_type: PublicTicketType.optional(),
  assignments: z.array(assignment.extend({ type: PublicTicketType })).max(50),
  billing: z
    .object({
      name: z.string().optional(),
      address: z.string().optional(),
      tax_id: z.string().optional(),
    })
    .optional(),
});
const token = z.string().regex(/^[0-9a-f]{64}$/);
export const FlowInputs = {
  reserve: z.object({
    ...keyed,
    name: z.string().trim().min(1).max(200),
    qty: z.partialRecord(PublicTicketType, z.int()),
    discountCode: z.string().max(40).optional(),
  }),
  submit: z.object({ ...keyed, id: identifier, draft }),
  payment: z.object({ id: identifier, draftVersion: identifier }),
  ...Object.fromEntries(
    ['edit', 'extend', 'cancel', 'resend', 'revoke'].map((action) => [
      action,
      z.object({ ...keyed, id: identifier }),
    ]),
  ),
  ...Object.fromEntries(
    ['assign', 'reassign', 'transfer'].map((action) => [
      action,
      assignment.extend({ ...keyed, id: identifier }),
    ]),
  ),
  forms: z.object({}),
  dashboard: z.object({}),
  receipt: z.object({ id: identifier }),
  members: z.object({ id: identifier }),
  myOrganizations: z.object({}),
  membership: z.object({
    ...keyed,
    id: identifier,
    member: identifier,
    operation: z.enum(['remove', 'restore', 'promote', 'demote']),
  }),
  organizations: z.object({
    type: PublicTicketType,
    search: z.string().max(200).optional(),
    website: z.string().max(2048).optional(),
  }),
  org: z.object({
    ...keyed,
    org: organization,
    org_answers: answers.optional(),
    type: PublicTicketType,
  }),
  open: z.object({ token }),
  context: z.object({ token }),
  decline: z.object({ token, confirmed: z.literal(true) }),
  claim: z.object({ ...keyed, token, ...profile }),
  self: z.object({ ...keyed, id: identifier, ...profile }),
};
export const FlowResponse = z.union([z.looseObject({}), z.array(z.looseObject({}))]);
export const BulkConfirmation = z.object({ ...keyed, job: identifier });

export const PublicInvite = z.object({ event: z.string(), sender: z.string(), type: z.string() });
export const TicketVerification = z.object({
  email: z.string(),
  purpose: z.enum(['checkout', 'invite', 'managed']),
  code: z.string().regex(/^\d{6}$/),
  inviteToken: token.optional(),
});
export const TicketSession = z.object({ access_token: z.string(), refresh_token: z.string() });
export const BulkResult = z.object({
  remaining: z.record(z.string(), z.int()),
  id: identifier,
  completed: z.boolean(),
  rows: z.array(
    z.object({
      row: z.int(),
      email: z.string(),
      ticket_type: z.string(),
      name: z.string().nullable(),
      suggested_org_name: z.string().nullable(),
      error: z.string().nullable(),
      ticket: identifier.nullable(),
      invite: identifier.nullable(),
    }),
  ),
});
