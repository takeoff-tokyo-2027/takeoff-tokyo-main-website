import { SponsorSlug, SponsorCheckout } from '../../contracts/http.js';
import { HttpError, uuid, origin, rpc, EVENT } from './core.js';
import { environment } from './environment.js';

function checkoutAmountError() {
  return new HttpError(
    409,
    'The invoice amount is below the payment minimum. Ask the Takeoff Tokyo team to update it.',
  );
}

export function sponsorSlug(value) {
  if (!SponsorSlug.safeParse(value).success)
    throw new HttpError(
      400,
      'Use a URL slug of 1–80 lowercase letters, numbers, hyphens or underscores',
    );
  return value;
}

export async function sponsorCheckout(env, stripe, slug, input) {
  const command = (action, data) =>
    rpc(env, 'sponsor_command', {
      p_action: action,
      p_data: data,
    });
  const parsed = SponsorCheckout.safeParse(input);
  if (!parsed.success) throw new HttpError(400, 'Valid payer name and email required');
  const payer = { slug: sponsorSlug(slug), ...parsed.data };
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
