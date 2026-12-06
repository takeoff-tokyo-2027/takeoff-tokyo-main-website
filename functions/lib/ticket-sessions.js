import { HttpError, rpc } from './core.js';
import { matchesPayment } from './environment.js';
import { stripeClient } from './stripe-client.js';

export function recordTicketPayment(env, eventId, type, session) {
  if (session.client_reference_id !== session.metadata.order_id)
    throw new HttpError(400, 'Order reference mismatch');
  return rpc(env, 'process_stripe_event', {
    p_data: {
      ...(session.metadata.draft_version ? { draftVersion: session.metadata.draft_version } : {}),
      eventId,
      type,
      orderId: session.metadata.order_id,
      sessionId: session.id,
      paymentStatus: session.payment_status,
      amount: session.amount_total,
      currency: session.currency,
      paymentIntent: session.payment_intent,
    },
  });
}

export async function reconcileTicketSession(env, sessions, order) {
  const retrieve = () => sessions.retrieve(order.session_id);
  let session = await retrieve();
  if (
    !matchesPayment(env, session, session.livemode) ||
    session.metadata.flow_version !== '2' ||
    session.client_reference_id !== order.order_id ||
    session.metadata.order_id !== order.order_id ||
    session.id !== order.session_id
  )
    throw new Error('Ticket checkout session mismatch');
  if (session.status === 'open') {
    try {
      session = await sessions.expire(session.id);
    } catch (error) {
      // A payment or natural expiration can win the race with this request.
      session = await retrieve();
      if (session.status === 'open') throw error;
    }
  }
  if (!['expired', 'complete'].includes(session.status))
    throw new Error('Unknown ticket checkout status');
  const type =
    session.status === 'expired' ? 'checkout.session.expired' : 'checkout.session.completed';
  await recordTicketPayment(
    env,
    `reconcile:${session.id}:${session.status}:${session.payment_status}`,
    type,
    session,
  );
}

export async function expireTicketSessions(env) {
  const due = await rpc(env, 'due_ticket_checkouts');
  if (!due.length) return;
  const sessions = stripeClient(env).checkout.sessions;
  const results = await Promise.allSettled(
    due.map((order) => reconcileTicketSession(env, sessions, order)),
  );
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}
