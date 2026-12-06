import { PublicInvoice } from '../../contracts/http.js';
import { HttpError } from './core.js';
// Keep historical database values out of customer and staff payment responses.
const orderStatuses = new Set(['pending', 'paid', 'failed', 'expired', 'needs_review']);
function orderStatus(status) {
  return orderStatuses.has(status) ? status : 'needs_review';
}

export function orderPayment(order) {
  return { ...order, status: orderStatus(order.status) };
}

export function sponsorInvoice(invoice) {
  const { status, attempt_status } = PublicInvoice.shape;
  const result = PublicInvoice.safeParse({
    ...invoice,
    status: status.safeParse(invoice?.status).success ? invoice?.status : 'needs_review',
    attempt_status: attempt_status.safeParse(invoice?.attempt_status).success
      ? invoice?.attempt_status
      : 'needs_review',
  });
  if (!result.success) throw new HttpError(502, 'Invalid sponsor invoice from ticketing service');
  return result.data;
}
