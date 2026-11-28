import { HttpError, text, email, uuid, origin, rpc, EVENT } from './core.js';
import { environment } from './environment.js';

// JPY uses whole yen. USD and EUR use cents.
const MINIMUM_SPONSOR_AMOUNT = 50;

function checkoutAmountError() {
  return new HttpError(
    409,
    'The invoice amount is below the payment minimum. Ask the Takeoff Tokyo team to update it.',
  );
}

export function sponsorSlug(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(value))
    throw new HttpError(
      400,
      'Use a URL slug of 1–80 lowercase letters, numbers, hyphens or underscores',
    );
  return value;
}

export function sponsorInput(input) {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || input.amount > 99999999)
    throw new HttpError(400, 'Enter a positive amount of at most 99,999,999 minor units');
  const currency = String(input.currency || '').toUpperCase();
  if (!['JPY', 'USD', 'EUR'].includes(currency)) throw new HttpError(400, 'Choose JPY, USD or EUR');
  if (input.amount < MINIMUM_SPONSOR_AMOUNT) {
    const minimum = new Intl.NumberFormat('en', { style: 'currency', currency }).format(
      currency === 'JPY' ? MINIMUM_SPONSOR_AMOUNT : MINIMUM_SPONSOR_AMOUNT / 100,
    );
    throw new HttpError(400, `Enter at least ${minimum} ${currency} for a sponsor invoice`);
  }
  if (!Array.isArray(input.perks) || input.perks.length > 30)
    throw new HttpError(400, 'Enter at most 30 package perks');
  return {
    name: text(input.name, 200, true),
    slug: sponsorSlug(input.slug),
    amount: input.amount,
    currency,
    perks: input.perks.map((v) => text(v, 300, true)),
    contactEmail: input.contactEmail ? email(input.contactEmail) : null,
    requestKey: uuid(input.requestKey),
  };
}

export async function sponsorCheckout(env, stripe, slug, input) {
  const command = (action, data) =>
    rpc(env, 'sponsor_command', {
      p_action: action,
      p_data: data,
    });
  const payer = {
    slug: sponsorSlug(slug),
    name: text(input.name, 200, true),
    email: email(input.email),
  };
  // The transaction snapshots the current price and serializes concurrent checkout requests.
  let attempt = await command('checkout', payer);
  while (attempt.verify_session_id) {
    const previous = await stripe.checkout.sessions.retrieve(attempt.verify_session_id);
    if (
      previous.id !== attempt.verify_session_id ||
      previous.status !== 'expired' ||
      previous.payment_status !== 'unpaid'
    )
      throw new HttpError(
        409,
        'The previous checkout is awaiting confirmation. Please check again shortly.',
      );
    attempt = await command('checkout', { ...payer, expiredSessionId: previous.id });
  }
  if (attempt.checkout_url) return { url: attempt.checkout_url };
  const base = `${origin(env)}/thanks-${slug}`;
  const session = await stripe.checkout.sessions
    .create(
      {
        mode: 'payment',
        adaptive_pricing: { enabled: false },
        branding_settings: { display_name: 'Takeoff Tokyo 2027' },
        customer_email: attempt.email,
        client_reference_id: attempt.id,
        expires_at: Math.floor(Date.parse(attempt.expires_at) / 1000),
        metadata: {
          type: 'sponsor',
          sponsor_id: attempt.invoice_id,
          sponsor_attempt_id: attempt.id,
          event_slug: EVENT,
          environment: environment(env),
        },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: attempt.currency.toLowerCase(),
              unit_amount: attempt.amount,
              product_data: {
                name: `${attempt.sponsor_name} — Takeoff Tokyo 2027 Sponsorship`,
              },
            },
          },
        ],
        success_url: `${base}?payment=processing&attempt=${attempt.id}`,
        cancel_url: `${base}?canceled=1`,
      },
      { idempotencyKey: `sponsor:${environment(env)}:${attempt.id}` },
    )
    .catch(async (error) => {
      if (
        error?.code === 'amount_too_small' ||
        (error?.type === 'StripeInvalidRequestError' && error.statusCode === 400)
      ) {
        await command('creation_rejected', { id: attempt.id });
        if (error.code === 'amount_too_small') throw checkoutAmountError();
      }
      throw error;
    });
  await command('link', { id: attempt.id, sessionId: session.id, url: session.url });
  return { url: session.url };
}

export async function sponsorPayment(env, event, session) {
  if (session.client_reference_id !== session.metadata.sponsor_attempt_id)
    throw new HttpError(400, 'Sponsor reference mismatch');
  return rpc(env, 'sponsor_command', {
    p_action: 'payment',
    p_data: {
      eventId: event.id,
      type: event.type,
      id: uuid(session.metadata.sponsor_attempt_id),
      invoiceId: uuid(session.metadata.sponsor_id),
      sessionId: session.id,
      paymentStatus: session.payment_status,
      amount: session.amount_total,
      currency: session.currency,
      paymentIntent: session.payment_intent,
    },
  });
}
