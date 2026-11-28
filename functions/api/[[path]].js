import {
  newTicketInput,
  editTicketInput,
  editTicketCatalog,
  priceInput,
  checkTicketTotal,
  applyTicketPrice,
} from '../lib/ticket-pricing.js';
import {
  orderPayment,
  sponsorInvoice,
  registrationPayment,
  registrationPaymentStatus,
} from '../lib/payment-status.js';
import { requestSignIn } from '../lib/sign-in.js';
import { ensureBootstrapAdmin } from '../lib/admin-bootstrap.js';
import {
  sponsorInput,
  sponsorSlug,
  sponsorCheckout,
  sponsorPayment,
} from '../lib/sponsor-invoices.js';
import { environment, stripeSecret, matchesPayment, allowedOrigin } from '../lib/environment.js';
import Stripe from 'stripe';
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
  text,
  checkoutInput,
  attendeeInput,
  origin,
  sha256,
  signCredential,
  verifyCredential,
  discountCode,
  discountInput,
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
      },
      error.status || 500,
    );
  }
}
function stripeClient(env) {
  return new Stripe(
    stripeSecret({ ...env, STRIPE_SECRET_KEY: required(env, 'STRIPE_SECRET_KEY') }),
    { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 2 },
  );
}
function lazyCatalogStripe(env) {
  let client;
  const stripe = () => (client ??= stripeClient(env));
  return {
    get products() {
      return stripe().products;
    },
    get prices() {
      return stripe().prices;
    },
  };
}
async function route(request, env, waitUntil, onPaymentConfirmed) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '');
  const method = request.method;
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
  if (method === 'POST' && path === '/api/auth/request-code')
    return json(await requestSignIn(env, await body(request), waitUntil));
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
      return json(await sponsorCheckout(env, stripeClient(env), slug, await body(request)));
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
    if (Date.now() - Date.parse(order.created_at) > 23 * 60 * 60 * 1000)
      throw new HttpError(
        409,
        'This checkout attempt is too old to resume. Restart payment to try again.',
        'checkout_restart_required',
      );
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
        metadata: { order_id: order.id, event_slug: EVENT, environment: environment(env) },
        line_items: order.items.map((i) => ({ price: i.stripe_price_id, quantity: i.quantity })),
        success_url: `${origin(env)}/account/tickets?order=${order.id}`,
        cancel_url: `${origin(env)}/?checkout=canceled`,
      },
      { idempotencyKey: `checkout:${order.id}` },
    );
    await rpc(env, 'ticket_command', {
      p_action: 'order:link',
      p_user: null,
      p_data: {
        id: order.id,
        requestKey: data.requestKey,
        sessionId: session.id,
        url: session.url,
      },
    });
    return json({ orderId: order.id, url: session.url });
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
  if (path === '/api/me' || path.startsWith('/api/admin/')) await ensureBootstrapAdmin(env, user);
  const command = (action, data = {}) =>
    rpc(env, 'ticket_command', { p_action: action, p_user: user.id, p_data: data });
  const sponsorCommand = (action, data = {}) =>
    rpc(env, 'sponsor_command', { p_action: action, p_user: user.id, p_data: data });
  if (path === '/api/admin/sponsors') {
    if (method === 'GET') {
      const list = await sponsorCommand('list');
      return json({ ...list, sponsors: list.sponsors.map(sponsorInvoice) });
    }
    if (method === 'POST')
      return json(
        sponsorInvoice(await sponsorCommand('create', sponsorInput(await body(request)))),
        201,
      );
  }
  const adminSponsor = path.match(/^\/api\/admin\/sponsors\/([^/]+)(\/views)?$/);
  if (adminSponsor) {
    const id = uuid(adminSponsor[1]);
    if (method === 'GET' && adminSponsor[2]) return json(await sponsorCommand('views', { id }));
    if (!adminSponsor[2] && (method === 'PATCH' || method === 'DELETE')) {
      const input = await body(request);
      if (!Number.isSafeInteger(input.version) || input.version < 1)
        throw new HttpError(400, 'Invoice version required');
      if (method === 'DELETE')
        return json(await sponsorCommand('delete', { id, version: input.version }));
      return json(
        sponsorInvoice(
          await sponsorCommand('update', { ...sponsorInput(input), id, version: input.version }),
        ),
      );
    }
  }
  if (method === 'GET' && path === '/api/me') {
    const profile = await command('me');
    return json({ ...profile, orders: profile.orders.map(orderPayment) });
  }
  if (method === 'GET' && path === '/api/me/tickets')
    return json({ tickets: await command('tickets:list') });
  if (path === '/api/admin/discounts') {
    if (method === 'GET') return json({ discounts: await command('discount:list') });
    if (method === 'POST')
      return json(await command('discount:create', discountInput(await body(request))), 201);
  }
  let match;
  if ((match = path.match(/^\/api\/admin\/discounts\/([^/]+)(\/uses)?$/))) {
    const id = uuid(match[1]);
    if (method === 'GET' && match[2]) {
      const offset = Number(url.searchParams.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new HttpError(400, 'Invalid pagination offset');
      return json({ uses: (await command('discount:uses', { id, offset })).map(orderPayment) });
    }
    if (!match[2] && method === 'PATCH')
      return json(
        await command('discount:update', {
          ...discountInput(await body(request), { creating: false }),
          id,
        }),
      );
    if (!match[2] && method === 'DELETE') return json(await command('discount:delete', { id }));
  }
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
  if (method === 'POST' && path === '/api/checkins') {
    const { credential } = await body(request);
    return json(await command('checkin', { tokenHash: await verifyCredential(env, credential) }));
  }
  if (method === 'GET' && path === '/api/admin/tickets') {
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new HttpError(400, 'Invalid pagination offset');
    const filter = Object.fromEntries(
      ['type', 'status', 'payment', 'checkin', 'day'].map((k) => [
        k,
        url.searchParams.get(k) || '',
      ]),
    );
    if (
      filter.checkin &&
      (!['yes', 'no'].includes(filter.checkin) ||
        !['2027-03-17', '2027-03-18'].includes(filter.day))
    )
      throw new HttpError(400, 'Select a valid event day');
    if (filter.payment && registrationPaymentStatus(filter.payment) !== filter.payment)
      throw new HttpError(400, 'Invalid payment status');
    const list = await rpc(env, 'admin_read', {
      p_user: user.id,
      p_kind: 'list',
      p_data: { ...filter, q: text(url.searchParams.get('q') || '', 200), offset },
    });
    return json({ ...list, tickets: list.tickets.map(registrationPayment) });
  }
  const registration = (action, data) =>
    rpc(env, 'admin_registration', { p_user: user.id, p_action: action, p_data: data });
  if (
    (method === 'POST' && path === '/api/admin/tickets') ||
    (method === 'PATCH' && (match = path.match(/^\/api\/admin\/tickets\/([^/]+)$/)))
  ) {
    const data = await body(request);
    const fields = {
      name: text(data.name, 200, true),
      email: email(data.email),
      type: text(data.type, 40, true),
      company: text(data.company),
      role: text(data.role),
    };
    if (method === 'POST')
      return json(
        await registration('create', { ...fields, requestKey: uuid(data.requestKey) }),
        201,
      );
    return json(
      await registration('edit', {
        ...fields,
        id: uuid(match[1]),
        previousEmail: text(data.previousEmail, 254, true),
        previousUpdate: text(data.previousUpdate, 50),
      }),
    );
  }
  if (method === 'POST' && path === '/api/admin/tickets/resend') {
    const data = await body(request);
    if (!Array.isArray(data.ids) || !data.ids.length || data.ids.length > 100)
      throw new HttpError(400, 'Select between 1 and 100 tickets.');
    return json(
      await registration('resend_selected', {
        ids: data.ids.map(uuid),
        requestKey: uuid(data.requestKey),
      }),
      202,
    );
  }
  if (method === 'POST' && (match = path.match(/^\/api\/admin\/tickets\/([^/]+)\/resend$/))) {
    const data = await body(request);
    return json(
      await registration('resend', { id: uuid(match[1]), requestKey: uuid(data.requestKey) }),
      202,
    );
  }
  const catalogCommand = (action, data = {}) =>
    rpc(env, 'ticket_catalog_admin', { p_user: user.id, p_action: action, p_data: data });
  if (path === '/api/admin/ticket-types') {
    if (method === 'GET') return json(await catalogCommand('list'));
    if (method === 'POST')
      return json(await catalogCommand('create', newTicketInput(await body(request))), 201);
  }
  if (method === 'PATCH' && path === '/api/admin/ticket-sales') {
    const data = await body(request);
    if (typeof data.enabled !== 'boolean') throw new HttpError(400, 'Sales state required');
    return json(await catalogCommand('sales', { enabled: data.enabled }));
  }
  if ((match = path.match(/^\/api\/admin\/ticket-types\/([^/]+)(?:\/(prices|restore))?$/))) {
    const id = uuid(match[1]);
    if (!match[2] && method === 'PATCH') {
      const input = editTicketInput(await body(request));
      return json(
        await editTicketCatalog(
          lazyCatalogStripe(env),
          (data) => rpc(env, 'save_ticket_catalog_edit', { p_user: user.id, p_data: data }),
          id,
          input,
          environment(env),
        ),
      );
    }
    if (!match[2] && method === 'DELETE') return json(await catalogCommand('delete', { id }));
    if (match[2] === 'restore' && method === 'POST')
      return json(await catalogCommand('restore', { id }));
    if (match[2] === 'prices' && method === 'POST') {
      const input = priceInput(await body(request));
      const command = (action, data) =>
        action === 'price:commit'
          ? rpc(env, 'commit_named_ticket_price', { p_user: user.id, p_data: data })
          : catalogCommand(action, data);
      return json(
        await applyTicketPrice(lazyCatalogStripe(env), command, id, input, environment(env)),
      );
    }
  }
  if (method === 'GET' && (match = path.match(/^\/api\/admin\/tickets\/([^/]+)$/)))
    return json(
      registrationPayment(
        await rpc(env, 'admin_read', {
          p_user: user.id,
          p_kind: 'detail',
          p_data: { id: uuid(match[1]) },
        }),
      ),
    );
  if (method === 'POST' && path === '/api/admin/crew-tickets') {
    const data = await body(request);
    return json(
      await rpc(env, 'issue_crew_ticket', {
        p_user: user.id,
        p_name: text(data.name, 200, true),
        p_email: email(data.email),
        p_request_key: uuid(data.requestKey),
      }),
      201,
    );
  }
  if (method === 'POST' && (match = path.match(/^\/api\/admin\/tickets\/([^/]+)\/revoke$/)))
    return json(await command('ticket:revoke', { id: uuid(match[1]) }));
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
