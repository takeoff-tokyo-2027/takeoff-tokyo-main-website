import test from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { sponsorInput, sponsorCheckout } from '../functions/lib/sponsor-invoices.js';
import { onRequest } from '../functions/api/[[path]].js';
import { emailContent } from '../workers/email-outbox.js';
import { sponsorSQL } from '../scripts/sponsor-migrations.mjs';

const id = '00000000-0000-4000-8000-000000000029';
const attemptId = '00000000-0000-4000-8000-000000000030';
const env = {
  APP_ENV: 'staging',
  SUPABASE_DB_SCHEMA: 'staging',
  SITE_URL: 'https://dev.example',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  STRIPE_SECRET_KEY: 'sk_test_example',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
};
const input = {
  name: 'Demo Sponsor',
  slug: 'demo-sponsor',
  amount: 12550,
  currency: 'USD',
  perks: ['Booth'],
  requestKey: id,
};
function mockFetch(t, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = fn;
  t.after(() => {
    globalThis.fetch = original;
  });
}
function request(path, data, headers = {}) {
  return new Request(env.SITE_URL + '/api' + path, {
    method: data ? 'POST' : 'GET',
    headers,
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
}
test('sponsor validation rejects unsafe amounts, unsupported currencies, malformed slugs and oversized perks', () => {
  assert.equal(sponsorInput(input).amount, 12550);
  for (const invalid of [
    { amount: 1.5 },
    { amount: -1 },
    { amount: 100000000 },
    { currency: 'GBP' },
    { slug: '../bad' },
    { perks: Array(31).fill('x') },
    { contactEmail: 'bad' },
    { requestKey: 'bad' },
  ])
    assert.throws(() => sponsorInput({ ...input, ...invalid }));
});
test('sponsor invoices enforce the minimum in each supported currency', () => {
  for (const [currency, minimum] of Object.entries({ JPY: '¥50', USD: '$0.50', EUR: '€0.50' })) {
    assert.throws(() => sponsorInput({ ...input, currency, amount: 49 }), {
      message: `Enter at least ${minimum} ${currency} for a sponsor invoice`,
      status: 400,
    });
    assert.equal(sponsorInput({ ...input, currency, amount: 50 }).amount, 50);
  }
});
test('checkout rejects a legacy invoice below the minimum before reserving an attempt', async (t) => {
  const calls = [];
  mockFetch(t, async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json(
      { code: 'P0001', message: 'The invoice amount is below the payment minimum.' },
      { status: 400 },
    );
  });
  const response = await onRequest({
    request: request('/sponsors/demo-sponsor/checkout', {
      name: 'Payer',
      email: 'payer@example.test',
    }),
    env,
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /below the payment minimum/);
  assert.deepEqual(calls, [
    {
      p_action: 'checkout',
      p_data: { slug: 'demo-sponsor', name: 'Payer', email: 'payer@example.test' },
    },
  ]);
});
test('checkout reports a higher Stripe minimum as an invoice amount error', async (t) => {
  const payer = { name: 'Payer', email: 'payer@example.test' };
  const actions = [];
  mockFetch(t, async (_url, options) => {
    actions.push(JSON.parse(options.body));
    return Response.json({
      ...input,
      amount: 50,
      id: attemptId,
      expires_at: '2026-11-28T10:00:00Z',
    });
  });
  const stripe = {
    checkout: {
      sessions: {
        create: async () => {
          throw Object.assign(new Error('The amount is below the minimum'), {
            code: 'amount_too_small',
          });
        },
      },
    },
  };
  await assert.rejects(sponsorCheckout(env, stripe, input.slug, payer), {
    status: 409,
    message: /below the payment minimum/,
  });
  assert.deepEqual(actions[1], { p_action: 'creation_rejected', p_data: { id: attemptId } });
  actions.length = 0;
  stripe.checkout.sessions.create = async () => {
    throw new Error('Network timeout');
  };
  await assert.rejects(sponsorCheckout(env, stripe, input.slug, payer), /Network timeout/);
  assert.deepEqual(
    actions.map((a) => a.p_action),
    ['checkout'],
  );
});
test('sponsor checkout uses server snapshot, branding, minor units, idempotency and environment metadata', async (t) => {
  const calls = [];
  const attempt = {
    id: attemptId,
    invoice_id: id,
    sponsor_name: 'Demo Sponsor',
    amount: 12550,
    currency: 'USD',
    perks: ['Booth'],
    email: 'payer@example.test',
    expires_at: new Date(Date.now() + 31 * 60 * 1000).toISOString(),
  };
  mockFetch(t, async (_url, options) => {
    assert.equal(options.headers['Content-Profile'], 'staging');
    const data = JSON.parse(options.body);
    calls.push(data);
    return Response.json(data.p_action === 'link' ? {} : attempt);
  });
  const stripe = {
    checkout: {
      sessions: {
        create: async (data, options) => {
          assert.equal(data.line_items[0].price_data.unit_amount, 12550);
          assert.equal(data.line_items[0].price_data.currency, 'usd');
          assert.equal(data.branding_settings.display_name, 'Takeoff Tokyo 2027');
          assert.deepEqual(data.line_items[0].price_data.product_data, {
            name: 'Demo Sponsor — Takeoff Tokyo 2027 Sponsorship',
          });
          assert.doesNotMatch(JSON.stringify(data), /Super Office Hours/);
          assert.deepEqual(data.metadata, {
            type: 'sponsor',
            sponsor_id: id,
            sponsor_attempt_id: attemptId,
            event_slug: 'takeoff-tokyo-2027',
            environment: 'staging',
          });
          assert.equal(options.idempotencyKey, `sponsor:staging:${attemptId}`);
          assert.equal(
            data.success_url,
            'https://dev.example/thanks-demo-sponsor?payment=processing&attempt=' + attemptId,
          );
          return { id: 'cs_sponsor', url: 'https://checkout.stripe.com/sponsor' };
        },
      },
    },
  };
  const result = await sponsorCheckout(env, stripe, 'demo-sponsor', {
    name: 'Payer',
    email: attempt.email,
    amount: 1,
  });
  assert.equal(result.url, 'https://checkout.stripe.com/sponsor');
  assert.deepEqual(
    calls.map((c) => c.p_action),
    ['checkout', 'link'],
  );
  assert.equal(calls[0].p_data.amount, undefined);
  attempt.checkout_url = result.url;
  assert.deepEqual(
    await sponsorCheckout(env, {}, 'demo-sponsor', { name: 'Payer', email: attempt.email }),
    result,
  );
});
test('replacing a linked checkout requires Stripe to confirm it expired unpaid', async (t) => {
  const sessionId = 'cs_demo_previous';
  const payer = { name: 'Payer', email: 'payer@example.test', expiredSessionId: sessionId };
  const calls = [];
  mockFetch(t, async (_url, options) => {
    const { p_action, p_data } = JSON.parse(options.body);
    assert.equal(p_action, 'checkout');
    calls.push(p_data);
    return Response.json(
      p_data.expiredSessionId
        ? { checkout_url: 'https://example.test/replacement' }
        : { verify_session_id: sessionId },
    );
  });
  let previous;
  const stripe = {
    checkout: {
      sessions: {
        retrieve: async (id) => {
          assert.equal(id, sessionId);
          return { id, ...previous };
        },
      },
    },
  };
  for (const [status, payment_status] of [
    ['complete', 'paid'],
    ['complete', 'unpaid'],
    ['open', 'unpaid'],
    ['expired', 'paid'],
  ]) {
    previous = { status, payment_status };
    await assert.rejects(sponsorCheckout(env, stripe, input.slug, payer), { status: 409 });
  }
  assert.equal(calls.length, 4);
  previous = { status: 'expired', payment_status: 'unpaid' };
  assert.equal(
    (await sponsorCheckout(env, stripe, input.slug, payer)).url,
    'https://example.test/replacement',
  );
  assert.equal(calls.length, 6);
  assert.equal(calls[5].expiredSessionId, sessionId);
});
test('sponsor admin API requires authentication and delegates role checks to service-only RPC', async (t) => {
  mockFetch(t, async (url, options) => {
    if (String(url).includes('/auth/v1/user'))
      return Response.json({ id, email_confirmed_at: new Date().toISOString() });
    const data = JSON.parse(options.body);
    assert.equal(data.p_user, id);
    return Response.json({ code: '42501', message: 'Admin required' }, { status: 403 });
  });
  assert.equal((await onRequest({ request: request('/admin/sponsors'), env })).status, 401);
  assert.equal(
    (
      await onRequest({
        request: request('/admin/sponsors', null, { Authorization: 'Bearer test' }),
        env,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await onRequest({
        request: request(
          '/sponsors/demo-sponsor/checkout',
          {},
          { Origin: 'https://foreign.example' },
        ),
        env,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await onRequest({
        request: request('/sponsors/demo-sponsor', null, { 'X-Takeoff-Environment': 'local' }),
        env,
      })
    ).status,
    409,
  );
});
test('sponsor delete forwards the displayed version and rejects a missing version', async (t) => {
  const deletes = [];
  mockFetch(t, async (url, options) => {
    if (new URL(url).pathname === '/auth/v1/user')
      return Response.json({ id, email_confirmed_at: '2026-11-01' });
    deletes.push(JSON.parse(options.body));
    return Response.json({});
  });
  const remove = (version) =>
    onRequest({
      env,
      request: new Request(env.SITE_URL + '/api/admin/sponsors/' + id, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer test' },
        body: JSON.stringify({ version }),
      }),
    });
  assert.equal((await remove()).status, 400);
  assert.equal((await remove(3)).status, 200);
  assert.deepEqual(deletes, [{ p_action: 'delete', p_user: id, p_data: { id, version: 3 } }]);
});
test('public sponsor reads omit auth and browser-supplied payment state', async (t) => {
  mockFetch(t, async (url, options) => {
    assert.match(String(url), /rpc\/sponsor_command$/);
    assert.deepEqual(JSON.parse(options.body), {
      p_action: 'public',
      p_data: { slug: 'demo-sponsor' },
    });
    return Response.json({ ...input, status: 'pending' });
  });
  const response = await onRequest({ request: request('/sponsors/demo-sponsor?paid=1'), env });
  assert.equal((await response.json()).status, 'pending');
});
test('return links read the specific checkout attempt and normalize historical payment states', async (t) => {
  let expected;
  let invoice;
  mockFetch(t, async (url, options) => {
    assert.match(String(url), /rpc\/sponsor_command$/);
    assert.deepEqual(JSON.parse(options.body), { p_action: 'public', p_data: expected });
    return Response.json(invoice);
  });
  expected = { slug: input.slug, attemptId };
  for (const status of ['pending', 'processing', 'paid', 'failed', 'expired', null, 'archived']) {
    invoice = { ...input, status: 'pending', attempt_status: status };
    const response = await onRequest({
      request: request('/sponsors/demo-sponsor?payment=processing&attempt=' + attemptId),
      env,
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.status, 'pending');
    assert.equal(data.attempt_status, status === 'archived' ? 'needs_review' : status);
  }
  expected = { slug: input.slug, legacyReturn: true };
  invoice = { ...input, status: 'archived', attempt_status: null };
  const legacy = await onRequest({
    request: request('/sponsors/demo-sponsor?payment=processing'),
    env,
  });
  assert.equal((await legacy.json()).status, 'needs_review');
  const invalid = await onRequest({
    request: request('/sponsors/demo-sponsor?attempt=invalid'),
    env,
  });
  assert.equal(invalid.status, 400);
});

test('signed sponsor webhooks stay separate from ticket fulfillment and ignore other environments', async (t) => {
  let actions = [];
  const session = {
    id: 'cs_sponsor',
    client_reference_id: attemptId,
    metadata: {
      type: 'sponsor',
      sponsor_id: id,
      sponsor_attempt_id: attemptId,
      event_slug: 'takeoff-tokyo-2027',
      environment: 'staging',
    },
    amount_total: 12550,
    currency: 'usd',
    payment_status: 'paid',
    payment_intent: 'pi_sponsor',
  };
  mockFetch(t, async (url, options) => {
    if (String(url).startsWith('https://api.stripe.com/')) return Response.json(session);
    assert.match(String(url), /rpc\/sponsor_command$/);
    actions.push(JSON.parse(options.body));
    return Response.json({});
  });
  const stripe = new Stripe(env.STRIPE_SECRET_KEY);
  async function deliver(overrides = {}) {
    const payload = JSON.stringify({
      id: 'evt_sponsor',
      type: 'checkout.session.completed',
      livemode: false,
      data: { object: session },
      ...overrides,
    });
    return onRequest({
      env,
      request: new Request(env.SITE_URL + '/api/stripe-webhook', {
        method: 'POST',
        body: payload,
        headers: {
          'stripe-signature': stripe.webhooks.generateTestHeaderString({
            payload,
            secret: env.STRIPE_WEBHOOK_SECRET,
          }),
        },
      }),
    });
  }
  assert.equal((await deliver()).status, 200);
  assert.equal(actions[0].p_action, 'payment');
  assert.equal(actions[0].p_data.amount, 12550);
  actions = [];
  assert.equal((await deliver({ livemode: true })).status, 200);
  assert.equal(actions.length, 0);
  session.metadata.environment = 'local';
  assert.equal((await deliver()).status, 200);
  assert.equal(actions.length, 0);
});
test('sponsor email links to the invoice and omits package perks', () => {
  const result = emailContent(
    {
      template: 'sponsor',
      payload: {
        name: '<Payer>',
        sponsorName: 'Demo Sponsor & Partners',
        amount: 12550,
        currency: 'USD',
        perks: ['<Booth>'],
        slug: 'demo-sponsor',
      },
    },
    env.SITE_URL,
  );
  assert.match(result.textContent, /\$125\.50/);
  assert.match(result.htmlContent, /&lt;Payer&gt;/);
  assert.doesNotMatch(result.htmlContent, /Booth/);
  assert.doesNotMatch(result.textContent, /Booth/);
  assert.match(result.htmlContent, />View sponsorship invoice<\/a>/);
  assert.match(
    result.textContent,
    /View sponsorship invoice: https:\/\/dev.example\/thanks-demo-sponsor/,
  );
  assert.match(result.htmlContent, /https:\/\/dev.example\/thanks-demo-sponsor/);
  assert.doesNotMatch(result.htmlContent, /Super Office Hours/);
});
test('review receipts acknowledge payment without confirming a package', () => {
  const receipt = emailContent(
    {
      template: 'sponsor',
      payload: {
        needsReview: true,
        sponsorName: 'Demo Sponsor',
        amount: 500,
        currency: 'USD',
      },
    },
    env.SITE_URL,
  );
  assert.doesNotMatch(receipt.subject + receipt.textContent + receipt.htmlContent, /confirmed/i);
  assert.match(receipt.textContent, /review the payment/);
  assert.match(receipt.textContent, /\$5\.00/);
});
test('staging sponsor migration maps every table and function to staging schemas', () => {
  const sql = sponsorSQL(true);
  assert.doesNotMatch(sql, /public\.|search_path=public|ticketing_private/);
  assert.match(sql, /staging.sponsor_command/);
  assert.match(sql, /staging_private.website_migrations/);
});
