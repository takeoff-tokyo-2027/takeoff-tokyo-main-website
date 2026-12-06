import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTicketPrice,
  editTicketCatalog,
  editTicketInput,
  priceInput,
} from '../functions/lib/catalog-pricing.js';
const id = crypto.randomUUID(),
  key = crypto.randomUUID();
test('price changes require valid JPY amounts and catalog edits require availability', () => {
  assert.throws(() => editTicketInput({ label: 'General', publicPurchase: 'true' }));
  for (const amount of [0, 1, 49, -1, 10.5, '500', 100000000])
    assert.throws(() => priceInput({ amount, requestKey: key }));
  assert.equal(priceInput({ amount: 500, requestKey: key }).amount, 500);
});
test('price changes authorize before Stripe and applied retries create nothing', async () => {
  const getStripe = () => {
    throw Error('Stripe must not be called');
  };
  await assert.rejects(
    () =>
      applyTicketPrice(
        getStripe,
        async () => {
          throw Error('Admin required');
        },
        id,
        { amount: 500, requestKey: key },
        'local',
      ),
    /Admin required/,
  );
  assert.deepEqual(
    await applyTicketPrice(getStripe, async () => ({ status: 'applied' }), id, {}, 'local'),
    { applied: true },
  );
  await assert.rejects(
    () => applyTicketPrice(getStripe, async () => ({ status: 'superseded' }), id, {}, 'local'),
    { status: 409 },
  );
});
test('new price uses an environment-specific product and a stable idempotency key', async () => {
  const calls = [];
  const operation = crypto.randomUUID();
  const stripe = {
    products: {
      retrieve: async () => {
        throw { statusCode: 404 };
      },
      create: async (data, options) => {
        calls.push({ data, options });
        return { id: data.id, active: true };
      },
    },
    prices: {
      create: async (data, options) => {
        calls.push({ data, options });
        return { id: 'price_test' };
      },
    },
  };
  const command = async (action, data) => {
    if (action === 'price:prepare')
      return { id: operation, amount: 500, label: 'General', status: 'pending' };
    assert.equal(action, 'price:commit');
    assert.equal(data.stripePriceId, 'price_test');
    return { applied: true };
  };
  await applyTicketPrice(() => stripe, command, id, { amount: 500, requestKey: key }, 'staging');
  assert.match(calls[0].data.id, new RegExp(`^tt_staging_${id}_[a-f0-9]{64}$`));
  assert.equal(calls[1].data.currency, 'jpy');
  assert.equal(calls[1].data.unit_amount, 500);
  assert.equal(calls[1].options.idempotencyKey, `ticket-price:${operation}:${calls[0].data.id}`);
  stripe.products.retrieve = async () => ({ id: `tt_staging_${id}`, active: true });
  await assert.rejects(
    () =>
      applyTicketPrice(
        () => stripe,
        async (action) =>
          action === 'price:prepare'
            ? { id: operation, amount: 500, status: 'pending' }
            : { conflict: true },
        id,
        {},
        'staging',
      ),
    { status: 409 },
  );
});

test('a priced rename prepares a matching product before publishing the catalog edit', async () => {
  const edits = [];
  const products = [];
  const prices = [];
  const stripe = {
    products: {
      retrieve: async () => {
        throw Object.assign(Error(), { statusCode: 404 });
      },
      create: async (product) => {
        products.push(product);
        return { ...product, active: true };
      },
    },
    prices: {
      create: async (price) => {
        prices.push(price);
        return { id: 'price_new' };
      },
    },
  };
  const save = async (data) => {
    edits.push(data);
    return data.previousPrice ? { saved: true } : { replacesPrice: key, amount: 3000 };
  };
  const edit = { label: 'Demo Admission', publicPurchase: true };
  assert.deepEqual(await editTicketCatalog(() => stripe, save, id, edit, 'local'), { saved: true });
  assert.deepEqual(edits, [
    { ...edit, id },
    { ...edit, id, previousPrice: key, stripePriceId: 'price_new' },
  ]);
  assert.equal(products[0].name, edit.label);
  assert.equal(prices[0].product, products[0].id);
  assert.equal(prices[0].unit_amount, 3000);
});

test('private pricing handler verifies the caller and environment before publishing a price', async (t) => {
  const { catalogRequest } = await import('../functions/lib/catalog-service.js');
  const env = {
    APP_ENV: 'staging',
    SUPABASE_DB_SCHEMA: 'staging',
    SUPABASE_URL: 'https://db.example.test',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service',
    STRIPE_SECRET_KEY: 'rk_test_catalog',
  };
  const actor = crypto.randomUUID();
  let allowed = false;
  const steps = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, hostname } = new URL(url);
    if (hostname === 'api.stripe.com') {
      steps.push(pathname);
      if (pathname.startsWith('/v1/products/'))
        return Response.json({ id: pathname.split('/').pop(), active: true });
      assert.equal(pathname, '/v1/prices');
      assert.equal(new URLSearchParams(options.body).get('unit_amount'), '1500');
      return Response.json({ id: 'price_test' });
    }
    assert.equal(hostname, 'db.example.test');
    if (pathname === '/auth/v1/user') {
      assert.equal(options.headers.Authorization, 'Bearer test-session');
      return Response.json({ id: actor, email_confirmed_at: '2026-11-01' });
    }
    const { p_user, p_action, p_data } = JSON.parse(options.body);
    assert.equal(p_user, actor);
    assert.equal(options.headers['Content-Profile'], 'staging');
    if (!allowed)
      return Response.json({ code: '42501', message: 'Admin required' }, { status: 403 });
    if (p_action === 'price:prepare') {
      steps.push(p_action);
      return Response.json({ id: key, label: 'Demo Ticket', amount: 1500, status: 'pending' });
    }
    steps.push(pathname);
    assert.equal(p_data.stripePriceId, 'price_test');
    return Response.json({ applied: true });
  });
  function send(stage, token) {
    const headers = { 'X-Takeoff-Environment': stage };
    if (token) headers.Authorization = 'Bearer test-session';
    return catalogRequest(
      new Request('https://staff.example.test/api/admin/ticket-types/' + id + '/prices', {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestKey: key, amount: 1500 }),
      }),
      env,
    );
  }
  assert.equal((await send('production', true)).status, 409);
  assert.equal((await send('staging', false)).status, 401);
  assert.equal((await send('staging', true)).status, 403);
  assert.deepEqual(steps, []);
  allowed = true;
  const response = await send('staging', true);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { applied: true });
  assert.equal(steps[0], 'price:prepare');
  assert.match(steps[1], /^\/v1\/products\/tt_staging_/);
  assert.deepEqual(steps.slice(2), ['/v1/prices', '/rest/v1/rpc/commit_named_ticket_price']);
});
