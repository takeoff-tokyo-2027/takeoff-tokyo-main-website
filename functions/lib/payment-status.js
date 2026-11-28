// Keep historical database values out of customer and staff payment responses.
const orderStatuses = new Set(['pending', 'paid', 'failed', 'expired', 'needs_review']);
const sponsorStatuses = new Set(['pending', 'processing', 'paid', 'needs_review']);
const attemptStatuses = new Set([
  'pending',
  'processing',
  'paid',
  'failed',
  'expired',
  'needs_review',
]);

function orderStatus(status) {
  return orderStatuses.has(status) ? status : 'needs_review';
}

export function orderPayment(order) {
  return { ...order, status: orderStatus(order.status) };
}

export function sponsorInvoice(invoice) {
  return {
    ...invoice,
    status: sponsorStatuses.has(invoice.status) ? invoice.status : 'needs_review',
    ...(invoice.attempt_status != null && !attemptStatuses.has(invoice.attempt_status)
      ? { attempt_status: 'needs_review' }
      : {}),
  };
}

export function registrationPaymentStatus(status) {
  return status === 'not_applicable' ? status : orderStatus(status);
}

export function registrationPayment(registration) {
  return {
    ...registration,
    payment_status: registrationPaymentStatus(registration.payment_status),
    ...(registration.purchase && { purchase: orderPayment(registration.purchase) }),
  };
}
