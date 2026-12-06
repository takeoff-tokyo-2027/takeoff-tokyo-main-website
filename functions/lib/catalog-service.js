import { stripeClient } from './stripe-client.js';
import { HttpError, authenticate, body, json, rpc, uuid } from './core.js';
import { environment } from './environment.js';
import {
  applyTicketPrice,
  editTicketCatalog,
  editTicketInput,
  priceInput,
} from './catalog-pricing.js';

// Only the named service binding exposes this handler. Its database commands
// check the verified caller's event role before returning a price to publish.
export async function catalogRequest(request, env) {
  try {
    const stage = environment(env);
    if (request.headers.get('X-Takeoff-Environment') !== stage)
      throw new HttpError(409, 'Staff and pricing environments do not match');
    const path = new URL(request.url).pathname.replace(/\/$/, '');
    const match = path.match(/^\/api\/admin\/ticket-types\/([^/]+)(\/prices)?$/);
    if (!match || request.method !== (match[2] ? 'POST' : 'PATCH'))
      throw new HttpError(404, 'Endpoint not found');
    const user = await authenticate(env, request);
    const id = uuid(match[1]);
    const data = await body(request);
    // Defer loading the key until a prepared change actually needs Stripe.
    const getStripe = () => stripeClient(env);
    if (match[2]) {
      const command = (action, input) =>
        action === 'price:commit'
          ? rpc(env, 'commit_named_ticket_price', { p_user: user.id, p_data: input })
          : rpc(env, 'ticket_catalog_admin', { p_user: user.id, p_action: action, p_data: input });
      return json(await applyTicketPrice(getStripe, command, id, priceInput(data), stage));
    }
    const save = (input) =>
      rpc(env, 'save_ticket_catalog_edit', { p_user: user.id, p_data: input });
    return json(await editTicketCatalog(getStripe, save, id, editTicketInput(data), stage));
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error('Ticket price change failed', error.name);
    return json(
      {
        error:
          'Unable to publish the ticket change. Check the pricing service configuration and retry.',
      },
      502,
    );
  }
}
