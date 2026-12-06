import { HttpError, uuid, text, sha256 } from './core.js';
export function editTicketInput(data) {
  if (typeof data.publicPurchase !== 'boolean')
    throw new HttpError(400, 'Specify whether this ticket is available for purchase');
  return { label: text(data.label, 120, true), publicPurchase: data.publicPurchase };
}
export function priceInput(data) {
  if (!Number.isSafeInteger(data.amount) || data.amount < 50 || data.amount > 99999999)
    throw new HttpError(400, 'Price must be a whole-yen amount between 50 and 99999999');
  return { amount: data.amount, requestKey: uuid(data.requestKey) };
}
export async function applyTicketPrice(getStripe, command, id, input, envName) {
  // Authorization and request-key validation happen before any Stripe mutation.
  const op = await command('price:prepare', { ...input, id });
  if (op.status === 'applied') return { applied: true };
  if (op.status === 'superseded')
    throw new HttpError(
      409,
      'Another admin changed the price. Reload and start a new price change.',
    );
  const price = await namedTicketPrice(getStripe(), envName, id, op.label, op.amount, op.id);
  const result = await command('price:commit', {
    id,
    operationId: op.id,
    stripePriceId: price.id,
    label: op.label,
  });
  if (result.conflict)
    throw new HttpError(
      409,
      'Another admin changed the price. Reload and start a new price change.',
    );
  return result;
}

async function namedTicketPrice(stripe, envName, id, label, amount, operationId) {
  const productId = `tt_${envName}_${id}_${await sha256(label)}`;
  let product;
  try {
    product = await stripe.products.retrieve(productId);
  } catch (error) {
    if (error.statusCode !== 404) throw error;
    try {
      product = await stripe.products.create(
        { id: productId, name: label, metadata: { ticket_type_id: id, environment: envName } },
        { idempotencyKey: `ticket-product:${productId}` },
      );
    } catch (failure) {
      if (failure.code !== 'resource_already_exists') throw failure;
      product = await stripe.products.retrieve(productId);
    }
  }
  if (!product.active) await stripe.products.update(product.id, { active: true });
  return stripe.prices.create(
    {
      currency: 'jpy',
      unit_amount: amount,
      product: product.id,
      metadata: { ticket_type_id: id, environment: envName, operation_id: operationId },
    },
    { idempotencyKey: `ticket-price:${operationId}:${productId}` },
  );
}

export async function editTicketCatalog(getStripe, save, id, input, envName) {
  const edit = { ...input, id };
  const result = await save(edit);
  if (!result.replacesPrice) return result;
  // Create the replacement before atomically publishing the new label and price.
  const price = await namedTicketPrice(
    getStripe(),
    envName,
    id,
    input.label,
    result.amount,
    result.replacesPrice,
  );
  return save({ ...edit, previousPrice: result.replacesPrice, stripePriceId: price.id });
}
