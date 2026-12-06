import { csvUpload } from '../lib/bulk-assignment.js';
import {
  FlowInputs,
  BulkConfirmation,
  BulkResult,
  PublicInvite,
  CheckoutLink,
} from '../../contracts/http.js';
import { checkTicketTotal } from '../lib/ticket-pricing.js';
import { orderPayment, sponsorInvoice } from '../lib/payment-status.js';
import { requestSignIn, verifyTicketCode } from '../lib/sign-in.js';

import { sponsorSlug, sponsorCheckout, sponsorPayment } from '../lib/sponsor-invoices.js';
import { environment, matchesPayment, allowedOrigin } from '../lib/environment.js';
import Stripe from 'stripe';
import { stripeClient } from '../lib/stripe-client.js';
import {
  EVENT,
  HttpError,
  required,
  json,
  rpc,
  authenticate,
  body,
  uuid,
  email,
  checkoutInput,
  attendeeInput,
  origin,
  sha256,
  signCredential,
  discountCode,
} from '../lib/core.js';

export async function onRequest({ request, env, waitUntil, onPaymentConfirmed }) {
  try {
    return await route(request, env, waitUntil, onPaymentConfirmed);
  } catch (error) {
    if (!(error instanceof HttpError))
      console.error('Ticket API failure', error.name, error.message);
    return json(
      {
        error:
          error instanceof HttpError
            ? error.message
            : 'Unable to complete request. Please try again.',
        ...(error instanceof HttpError && error.code ? { code: error.code } : {}),
        ...(error instanceof HttpError && error.details ? { details: error.details } : {}),
      },
      error.status || 500,
    );
  }
}
async function route(request, env, waitUntil, onPaymentConfirmed) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '');
  const method = request.method;
  if (/^\/api\/admin(?:\/|$)/.test(path) || path === '/api/checkins')
    throw new HttpError(404, 'Endpoint not found');
  if (
    request.headers.has('X-Takeoff-Environment') &&
    request.headers.get('X-Takeoff-Environment') !== environment(env)
  )
    throw new HttpError(409, 'Frontend and API environments do not match');
  if (method === 'POST' && path === '/api/stripe-webhook')
    return webhook(request, env, onPaymentConfirmed);
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method))
    throw new HttpError(405, 'Method not allowed');
  if (method !== 'GET' && request.headers.get('Origin') && !allowedOrigin(env, request))
    throw new HttpError(403, 'Origin not allowed');
  if (method === 'GET' && path === '/api/ticket-types')
    return json(await rpc(env, 'ticket_command', { p_action: 'catalog', p_user: null }));
  if (method === 'POST' && path === '/api/auth/verify-ticket-code')
    return json(await verifyTicketCode(env, await body(request)));
  if (method === 'POST' && path === '/api/auth/request-code')
    return json(await requestSignIn(env, await body(request), waitUntil));
  if (method === 'POST' && path.startsWith('/api/ticket-flow/')) {
    const action = path.slice('/api/ticket-flow/'.length);
    if (action === 'bulk/preview' || action === 'bulk/confirm') {
      const user = await authenticate(env, request);
      const data = action.endsWith('preview')
        ? await csvUpload(request)
        : parseFlow(BulkConfirmation, await body(request));
      return json(
        BulkResult.parse(
          await rpc(env, 'bulk_assignment', {
            p_action: action.split('/')[1],
            p_user: user.id,
            p_data: data,
          }),
        ),
      );
    }
    if (!Object.hasOwn(FlowInputs, action))
      throw new HttpError(404, 'Operation not found', 'NOT_FOUND');
    const actor = ['open', 'decline'].includes(action) ? null : await authenticate(env, request);
    const input = await body(request, action === 'submit' ? 256000 : 20000);
    if (
      ['open', 'claim', 'context', 'decline'].includes(action) &&
      (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token))
    )
      throw new HttpError(
        404,
        'This link is no longer valid. Contact the person who sent it.',
        'INVITE_INVALID',
      );
    const data = parseFlow(FlowInputs[action], input);
    if (['organizations', 'members', 'myOrganizations', 'membership'].includes(action)) {
      const operation = {
        organizations: 'lookup',
        members: 'detail',
        myOrganizations: 'mine',
        membership: data.operation,
      }[action];
      return json(
        await rpc(env, 'organization_operation', {
          p_action: operation,
          p_user: actor.id,
          p_data: data,
        }),
      );
    }
    if (data.token) {
      data.tokenHash = await sha256(data.token);
      delete data.token;
      data.ipHash = await sha256('invite:' + (request.headers.get('CF-Connecting-IP') || 'local'));
    }
    const result = await rpc(env, 'ticket_flow', {
      p_action: action,
      p_user: actor?.id ?? null,
      p_data: data,
    });
    if (result?.failure)
      throw new HttpError(
        { EMAIL_MISMATCH: 403, RATE_LIMITED: 429 }[result.failure] || 404,
        result.failure === 'INVITE_INVALID'
          ? 'This link is no longer valid. Contact the person who sent it.'
          : result.failure.replaceAll('_', ' ').toLowerCase(),
        result.failure,
        result.details,
      );
    if (action === 'payment') return openPayment(env, result, data, data.draftVersion);
    return json(action === 'open' ? PublicInvite.parse(result) : result);
  }
  const sponsorMatch = path.match(/^\/api\/sponsors\/([^/]+)(?:\/(checkout|views))?$/);
  if (sponsorMatch) {
    const slug = sponsorSlug(sponsorMatch[1]);
    if (method === 'GET' && !sponsorMatch[2]) {
      const data = { slug };
      if (url.searchParams.has('attempt')) data.attemptId = uuid(url.searchParams.get('attempt'));
      else if (url.searchParams.get('payment') === 'processing') data.legacyReturn = true;
      return json(
        sponsorInvoice(await rpc(env, 'sponsor_command', { p_action: 'public', p_data: data })),
      );
    }
    if (method === 'POST' && sponsorMatch[2] === 'views')
      return json(
        sponsorInvoice(
          await rpc(env, 'sponsor_command', {
            p_action: 'view',
            p_data: { slug, city: request.cf?.city || '', country: request.cf?.country || '' },
          }),
        ),
      );
    if (method === 'POST' && sponsorMatch[2] === 'checkout')
      return json(
        CheckoutLink.parse(
          await sponsorCheckout(env, stripeClient(env), slug, await body(request)),
        ),
      );
    throw new HttpError(405, 'Method not allowed');
  }
  if (method === 'POST' && path === '/api/create-checkout') {
    const input = await body(request);
    const data = { ...checkoutInput(input), email: email(input.email) };
    const order = await rpc(env, 'ticket_command', {
      p_action: 'order:create',
      p_user: null,
      p_data: data,
    });
    return openPayment(env, order, data);
  }
  if (method === 'POST' && path === '/api/discounts/quote') {
    const input = await body(request);
    const selection = checkoutInput({ ...input, name: 'Quote', requestKey: crypto.randomUUID() });
    const quote = await rpc(env, 'ticket_command', {
      p_action: 'discount:quote',
      p_user: null,
      p_data: { qty: selection.qty, discountCode: discountCode(input.discountCode) },
    });
    checkTicketTotal(quote.total);
    return json(quote);
  }
  const user = await authenticate(env, request);
  const command = (action, data = {}) =>
    rpc(env, 'ticket_command', { p_action: action, p_user: user.id, p_data: data });
  if (method === 'GET' && path === '/api/me') {
    const profile = await command('me');
    return json({
      email: profile.email,
      canAccessTickets: profile.canAccessTickets,
      canAccessOrders: profile.canAccessOrders,
      hasPendingTransfer: profile.hasPendingTransfer,
      orders: profile.orders.map(orderPayment),
    });
  }
  if (method === 'GET' && path === '/api/me/tickets')
    return json({ tickets: await command('tickets:list') });
  let match;
  if (method === 'GET' && (match = path.match(/^\/api\/orders\/([^/]+)$/)))
    return json(orderPayment(await command('order:get', { id: uuid(match[1]) })));
  if ((match = path.match(/^\/api\/tickets\/([^/]+)\/(attendee|qr|transfers)$/))) {
    const id = uuid(match[1]);
    if (match[2] === 'attendee' && method === 'PATCH')
      return json(await command('attendee:save', { ...attendeeInput(await body(request)), id }));
    if (match[2] === 'qr' && method === 'GET') {
      const result = await command('qr', { id });
      return json({ credential: await signCredential(env, result.credentialId) });
    }
    if (match[2] === 'transfers' && method === 'POST') {
      const data = await body(request);
      const token = crypto.randomUUID() + crypto.randomUUID();
      return json(
        await command('transfer:create', {
          id,
          email: email(data.email),
          token,
          tokenHash: await sha256(token),
        }),
        201,
      );
    }
  }
  if (method === 'DELETE' && (match = path.match(/^\/api\/transfers\/([^/]+)$/)))
    return json(await command('transfer:cancel', { transferId: uuid(match[1]) }));
  if (method === 'POST' && (match = path.match(/^\/api\/transfers\/([^/]+)\/accept$/))) {
    if (!/^[\da-f-]{72}$/.test(match[1])) throw new HttpError(400, 'Invalid transfer invitation');
    return json(await command('transfer:accept', { tokenHash: await sha256(match[1]) }));
  }
  throw new HttpError(404, 'Endpoint not found');
}

async function webhook(request, env, onPaymentConfirmed) {
  const raw = await request.text();
  let event;
  try {
    event = await Stripe.webhooks.constructEventAsync(
      raw,
      request.headers.get('stripe-signature'),
      required(env, 'STRIPE_WEBHOOK_SECRET'),
    );
  } catch {
    throw new HttpError(400, 'Invalid webhook signature');
  }
  if (
    ![
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
      'checkout.session.expired',
    ].includes(event.type)
  )
    return json({ received: true });
  const incoming = event.data.object;
  if (!matchesPayment(env, incoming, event.livemode)) return json({ received: true });
  const session = await stripeClient(env).checkout.sessions.retrieve(incoming.id, {
    expand: ['line_items'],
  });
  if (!matchesPayment(env, session, event.livemode)) return json({ received: true });
  if (session.metadata?.type === 'sponsor') {
    await sponsorPayment(env, event, session);
  } else {
    if (session.client_reference_id !== session.metadata.order_id)
      throw new HttpError(400, 'Order reference mismatch');
    await rpc(env, 'process_stripe_event', {
      p_data: {
        ...(session.metadata.draft_version ? { draftVersion: session.metadata.draft_version } : {}),
        eventId: event.id,
        type: event.type,
        orderId: session.metadata.order_id,
        sessionId: session.id,
        paymentStatus: session.payment_status,
        amount: session.amount_total,
        currency: session.currency,
        paymentIntent: session.payment_intent,
      },
    });
  }
  if (
    ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(
      event.type,
    ) &&
    ['paid', 'no_payment_required'].includes(session.payment_status)
  )
    onPaymentConfirmed?.();
  return json({ received: true });
}

async function openPayment(env, order, data, version) {
  const receiptUrl = () => origin(env) + '/account/managed?order=' + order.id;
  if (version && ['paid', 'needs_review'].includes(order.status))
    return json({ orderId: order.id, url: receiptUrl() });
  if (['failed', 'expired'].includes(order.status))
    throw new HttpError(
      409,
      'This payment attempt ended. Restart payment to try again.',
      'checkout_restart_required',
    );
  if (order.paid_at || ['paid', 'needs_review'].includes(order.status))
    throw new HttpError(
      409,
      'This purchase is already complete. View your purchases or choose Buy again to make another purchase.',
      'checkout_already_completed',
    );
  if (order.status !== 'pending')
    throw new HttpError(409, 'Unable to resume this checkout. Please try again.');
  if (order.checkout_url) return json({ orderId: order.id, url: order.checkout_url });
  // Keep a retrying request bound to the same Stripe session, including after a failed DB link.
  if (!version && Date.now() - Date.parse(order.created_at) > 23 * 60 * 60 * 1000)
    throw new HttpError(
      409,
      'This checkout attempt is too old to resume. Restart payment to try again.',
      'checkout_restart_required',
    );
  if (version && order.total_amount === 0) {
    await rpc(env, 'process_stripe_event', {
      p_data: {
        eventId: 'free:' + order.id,
        type: 'checkout.session.completed',
        orderId: order.id,
        draftVersion: version,
        sessionId: 'free:' + order.id,
        paymentStatus: 'no_payment_required',
        amount: 0,
        currency: order.currency,
      },
    });
    return json({ orderId: order.id, url: receiptUrl() });
  }
  checkTicketTotal(order.total_amount, 'checkout_restart_required');
  const stripe = stripeClient(env);
  let discounts;
  if (order.discount_amount > 0) {
    const prices = await Promise.all(
      order.items.map((i) => stripe.prices.retrieve(i.stripe_price_id)),
    );
    const products = [
      ...new Set(
        prices
          .filter((_, index) =>
            order.discount_ticket_type_ids.includes(order.items[index].ticket_type_id),
          )
          .map((p) => (typeof p.product === 'string' ? p.product : p.product.id)),
      ),
    ];
    if (
      prices.some(
        (p, index) =>
          !order.discount_ticket_type_ids.includes(order.items[index].ticket_type_id) &&
          products.includes(typeof p.product === 'string' ? p.product : p.product.id),
      )
    )
      throw new HttpError(
        503,
        'Ticket types must have distinct Stripe products before discounts can be applied',
      );
    const coupon = await stripe.coupons.create(
      {
        id: `tt_${order.id}`,
        name: order.discount_code,
        duration: 'once',
        amount_off: order.discount_amount,
        currency: 'jpy',
        applies_to: { products },
        max_redemptions: 1,
      },
      { idempotencyKey: `coupon:${order.id}` },
    );
    discounts = [{ coupon: coupon.id }];
  }
  const session = await stripe.checkout.sessions.create(
    {
      ...(discounts ? { discounts } : {}),
      mode: 'payment',
      adaptive_pricing: { enabled: false },
      integration_identifier: 'takeoff_tokyo_checkout_xmbfqjrw',
      customer_email: order.buyer_email,
      client_reference_id: order.id,
      metadata: {
        ...(version ? { flow_version: '2', draft_version: version } : {}),
        order_id: order.id,
        event_slug: EVENT,
        environment: environment(env),
      },
      line_items: order.items.map((i) => ({ price: i.stripe_price_id, quantity: i.quantity })),
      success_url: version
        ? `${origin(env)}/account/managed?order=${order.id}`
        : `${origin(env)}/account/tickets?order=${order.id}`,
      cancel_url: version
        ? `${origin(env)}/account/managed?order=${order.id}&payment=canceled`
        : `${origin(env)}/?checkout=canceled`,
    },
    { idempotencyKey: `checkout:${order.id}` },
  );
  await rpc(env, version ? 'ticket_flow' : 'ticket_command', {
    p_action: version ? 'link' : 'order:link',
    p_user: version ? order.buyer_id : null,
    p_data: {
      id: order.id,
      ...(version ? { draftVersion: version } : { requestKey: data.requestKey }),
      sessionId: session.id,
      url: session.url,
    },
  });
  return json({ orderId: order.id, url: session.url });
}

function parseFlow(schema, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new HttpError(400, 'Check the highlighted fields', 'ANSWERS_INVALID', {
      field_errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code === 'too_big' ? 'TOO_LONG' : 'REQUIRED',
      })),
    });
  return parsed.data;
}
