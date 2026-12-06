import Stripe from 'stripe';
import { required } from './core.js';
import { stripeSecret } from './environment.js';

export function stripeClient(env) {
  return new Stripe(
    stripeSecret({ ...env, STRIPE_SECRET_KEY: required(env, 'STRIPE_SECRET_KEY') }),
    { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 2 },
  );
}
