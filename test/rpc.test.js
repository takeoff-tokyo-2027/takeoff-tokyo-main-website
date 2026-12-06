import test from 'node:test';
import assert from 'node:assert/strict';
import { rpc } from '../functions/lib/core.js';
import { onRequest } from '../functions/api/[[path]].js';
const env = {
  APP_ENV: 'local',
  SITE_URL: 'http://127.0.0.1:8788',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service',
};
test('RPC accepts actual 204 responses, empty successes and JSON results', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  for (const [response, expected] of [
    [new Response(null, { status: 204 }), null],
    [new Response('', { status: 200 }), null],
    [Response.json({ saved: true }), { saved: true }],
  ]) {
    globalThis.fetch = async () => response;
    assert.deepEqual(await rpc(env, 'finish_email'), expected);
  }
});
test('RPC preserves database errors and fails closed on malformed JSON', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async () =>
    Response.json({ code: '42501', message: 'Access denied' }, { status: 403 });
  await assert.rejects(() => rpc(env, 'private'), { status: 403, message: 'Access denied' });
  globalThis.fetch = async () => new Response('<html>upstream failed</html>', { status: 502 });
  await assert.rejects(() => rpc(env, 'private'), {
    status: 503,
    message: 'Ticketing service temporarily unavailable',
  });
});
test('terminal checkout orders offer explicit recovery while pending attempts resume', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const input = {
    name: 'Buyer',
    email: 'buyer@example.test',
    qty: { startup: 1 },
    requestKey: crypto.randomUUID(),
  };
  for (const status of ['failed', 'expired', 'paid', 'archived', 'needs_review', 'pending']) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return Response.json({
        id: crypto.randomUUID(),
        status,
        paid_at: status === 'archived' ? '2026-11-01' : null,
        checkout_url: 'https://checkout.stripe.test/existing',
      });
    };
    const response = await onRequest({
      request: new Request(env.SITE_URL + '/api/create-checkout', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
      env,
    });
    const result = await response.json();
    assert.equal(calls, 1);
    assert.equal(response.status, status === 'pending' ? 200 : 409);
    assert.equal(
      result.code,
      ['failed', 'expired'].includes(status)
        ? 'checkout_restart_required'
        : status === 'pending'
          ? undefined
          : 'checkout_already_completed',
    );
    if (status === 'pending') assert.equal(result.url, 'https://checkout.stripe.test/existing');
  }
});

test('aged unlinked checkout requests can restart without affecting linked pending sessions', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const input = {
    name: 'Buyer',
    email: 'buyer@example.test',
    qty: { startup: 1 },
    requestKey: crypto.randomUUID(),
  };
  for (const linked of [false, true]) {
    globalThis.fetch = async () =>
      Response.json({
        id: crypto.randomUUID(),
        status: 'pending',
        created_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        ...(linked ? { checkout_url: 'https://checkout.stripe.test/existing' } : {}),
      });
    const response = await onRequest({
      request: new Request(env.SITE_URL + '/api/create-checkout', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
      env,
    });
    const data = await response.json();
    assert.equal(response.status, linked ? 200 : 409);
    assert.equal(data.code, linked ? undefined : 'checkout_restart_required');
  }
});

test('public invoices and buyer orders normalize historical payment states', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const id = crypto.randomUUID();
  const order = { id, status: 'archived' };
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/auth/v1/user')
      return Response.json({ id, email: 'admin@example.test', email_confirmed_at: '2026-11-01' });
    const { p_action } = JSON.parse(options.body);
    if (p_action === 'me') return Response.json({ orders: [order] });
    if (p_action === 'public')
      return Response.json({
        name: 'Demo Sponsor',
        slug: 'demo-sponsor',
        amount: 5000,
        currency: 'JPY',
        perks: [],
        status: order.status,
      });
    return Response.json(order);
  };
  const get = async (path) => {
    const response = await onRequest({
      env,
      request: new Request(env.SITE_URL + '/api' + path, {
        headers: { Authorization: 'Bearer test' },
      }),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data), /archived/);
    return data;
  };
  assert.equal((await get('/sponsors/demo-sponsor')).status, 'needs_review');
  assert.equal((await get('/me')).orders[0].status, 'needs_review');
  assert.equal((await get('/orders/' + id)).status, 'needs_review');
});
