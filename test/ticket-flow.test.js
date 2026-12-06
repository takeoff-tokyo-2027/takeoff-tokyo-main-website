import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest } from '../functions/api/[[path]].js';
import { parseCsv, csvUpload } from '../functions/lib/bulk-assignment.js';
import { reconcileTicketSession } from '../functions/lib/ticket-sessions.js';
import { emailContent } from '../workers/email-outbox.js';
import { verifyTicketCode } from '../functions/lib/sign-in.js';
const env = {
  APP_ENV: 'local',
  SITE_URL: 'http://127.0.0.1:8788',
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_SERVICE_ROLE_KEY: 'test',
};
const token = 'ab'.repeat(32);
function request(action, data, headers = {}) {
  return onRequest({
    env,
    request: new Request(env.SITE_URL + '/api/ticket-flow/' + action, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    }),
  });
}
test('T-S09-17..19 public invite allowlist and generic invalid links', async (t) => {
  const info = { event: 'Test Conference', sender: 'Test', type: 'Startup' };
  let result = { ...info, email: 'private@example.test', prefill: { title: 'private' } };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const input = JSON.parse(options.body);
    assert.equal(input.p_user, null);
    assert.equal(input.p_action, 'open');
    assert.notEqual(input.p_data.tokenHash, token);
    assert.match(input.p_data.tokenHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(input.p_data).sort(), ['ipHash', 'tokenHash']);
    return Response.json(result);
  });
  assert.deepEqual(await (await request('open', { token, staff: true })).json(), info);
  result = { failure: 'INVITE_INVALID' };
  const unknown = await request('open', { token }),
    malformed = await request('open', { token: 'invalid' });
  assert.equal(unknown.status, 404);
  assert.equal(malformed.status, 404);
  assert.deepEqual(await unknown.json(), await malformed.json());
});
test('manager operations derive the user and ignore client claims of staff privileges', async (t) => {
  const id = crypto.randomUUID(),
    ticket = crypto.randomUUID(),
    key = crypto.randomUUID();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/auth/v1/user')
      return Response.json({ id, email_confirmed_at: '2027-01-10' });
    assert.deepEqual(JSON.parse(options.body), {
      p_user: id,
      p_action: 'assign',
      p_data: { id: ticket, email: 'recipient@example.test', requestKey: key },
    });
    return Response.json({ saved: true });
  });
  const data = {
    id: ticket,
    email: 'recipient@example.test',
    requestKey: key,
    p_user: crypto.randomUUID(),
    staff: true,
    reason: 'invalid',
  };
  assert.equal((await request('assign', data)).status, 401);
  assert.equal((await request('assign', data, { Authorization: 'Bearer session' })).status, 200);
  assert.equal((await request('link', {})).status, 404);
});
test('invite verification binds the OTP to its generation and never forwards the bearer token', async (t) => {
  const calls = [],
    generation = crypto.randomUUID();
  let allowed = true;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname;
    calls.push(path);
    const data = JSON.parse(opts.body);
    if (path.endsWith('ticket_verification_attempt')) {
      assert.equal(data.p_purpose, 'invite');
      assert.equal(data.p_email, 'recipient@example.test');
      assert.notEqual(data.p_hash, token);
      return Response.json(allowed ? generation : null);
    }
    if (path.endsWith('/verify')) {
      assert.deepEqual(data, { email: 'recipient@example.test', token: '123456', type: 'email' });
      return Response.json({ access_token: 'session', refresh_token: 'refresh', extra: 'hidden' });
    }
    assert.equal(data.p_generation, generation);
    return new Response(null, { status: 204 });
  });
  const data = {
    email: 'Recipient@example.test',
    inviteToken: token,
    purpose: 'invite',
    code: '123456',
  };
  assert.deepEqual(await verifyTicketCode(env, data), {
    access_token: 'session',
    refresh_token: 'refresh',
  });
  allowed = false;
  await assert.rejects(verifyTicketCode(env, data), { code: 'VERIFICATION_INVALID' });
  assert.equal(calls.filter((x) => x.endsWith('/verify')).length, 1);
});
const bytes = (s) => new TextEncoder().encode(s);
test('T-S12-04..14 CSV headers, quoted values, limits, UTF-8 and Shift_JIS', async () => {
  const input =
    '\uFEFFnotes,Ticket_Type,Email,name\r\nignored,STARTUP,test@example.test,"Example, ""Co."""\r\n';
  assert.deepEqual(parseCsv(bytes(input)), [
    {
      ticket_type: 'STARTUP',
      email: 'test@example.test',
      name: 'Example, "Co."',
      suggested_org_name: '',
    },
  ]);
  const header = 'email,ticket_type,name\na@example.test,startup,';
  assert.equal(
    parseCsv(Uint8Array.from([...bytes(header), 0x8e, 0x52, 0x93, 0x63]))[0].name,
    '山田',
  );
  for (const [content, code] of [
    [bytes('email,name\nx,y'), 'CSV_MISSING_COLUMN'],
    [bytes('email,ticket_type'), 'CSV_EMPTY'],
    [new Uint8Array(1000001), 'CSV_TOO_LARGE'],
    [bytes('email,ticket_type\n' + 'a@b.test,startup\n'.repeat(1001)), 'CSV_TOO_LARGE'],
    [Uint8Array.of(255, 254, 97, 0), 'CSV_ENCODING_UNSUPPORTED'],
  ]) {
    assert.throws(() => parseCsv(content), { code });
  }
  const order = crypto.randomUUID(),
    requestKey = crypto.randomUUID();
  const res = await csvUpload(
    new Request(env.SITE_URL, {
      method: 'POST',
      headers: { 'X-Order-Id': order, 'Idempotency-Key': requestKey },
      body: input,
    }),
  );
  assert.equal(res.order, order);
  assert.equal(res.requestKey, requestKey);
  assert.match(res.fileHash, /^[0-9a-f]{64}$/);
});
test('T-S08-22 and T-S15-03..04 invite email actions use token fragments in HTML and text', () => {
  const id = crypto.randomUUID(),
    payload = {
      sender: 'Test Buyer',
      event: 'Test Conference',
      type: 'Startup',
      org: 'Example Company',
      expiresAt: '2027-04-01T00:00:00Z',
      invite: id,
      prefill: { title: 'Hidden title' },
    };
  for (const template of ['invite', 'invite_reminder', 'transfer_requested']) {
    const content = emailContent({ template, payload }, env.SITE_URL, token);
    for (const output of [content.textContent, content.htmlContent]) {
      assert.ok(output.includes('/claim#' + token));
      assert.ok(output.includes('/claim?decline=1#' + token));
      assert.ok(output.includes('09:00 JST'));
      assert.ok(!output.includes(id));
      assert.ok(!output.includes('Hidden title'));
    }
  }
});

test('a zero-total submitted draft uses the settlement RPC and returns its receipt on replay', async (t) => {
  const id = crypto.randomUUID(),
    buyer = crypto.randomUUID(),
    draftVersion = crypto.randomUUID();
  let paid = false,
    settlements = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/auth/v1/user')
      return Response.json({ id: buyer, email_confirmed_at: '2027-01-10' });
    const params = JSON.parse(opts.body);
    if (path.endsWith('/ticket_flow')) {
      assert.deepEqual(params, {
        p_action: 'payment',
        p_user: buyer,
        p_data: { id, draftVersion },
      });
      return Response.json({
        id,
        status: paid ? 'paid' : 'pending',
        total_amount: 0,
        currency: 'JPY',
      });
    }
    assert.ok(path.endsWith('/process_stripe_event'));
    assert.equal(params.p_data.draftVersion, draftVersion);
    assert.equal(params.p_data.orderId, id);
    assert.equal(params.p_data.amount, 0);
    assert.equal(params.p_data.paymentStatus, 'no_payment_required');
    paid = true;
    settlements++;
    return Response.json({ processed: true });
  });
  for (let n = 0; n < 2; n++) {
    const res = await request('payment', { id, draftVersion }, { Authorization: 'Bearer session' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      orderId: id,
      url: env.SITE_URL + '/account/managed?order=' + id,
    });
  }
  assert.equal(settlements, 1);
});

test('a verification outage restores the reserved attempt while a rejected OTP consumes it', async (t) => {
  const generation = crypto.randomUUID();
  let provider,
    releases = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/verify')) return provider();
    if (url.endsWith('/ticket_verification_attempt')) return Response.json(generation);
    assert.ok(url.endsWith('/release_ticket_verification_attempt'));
    assert.deepEqual(JSON.parse(options.body), {
      p_email: 'buyer@example.test',
      p_generation: generation,
    });
    releases++;
    return new Response(null, { status: 204 });
  });
  const verify = () =>
    verifyTicketCode(env, { email: 'buyer@example.test', code: '123456', purpose: 'checkout' });
  provider = () => Response.json({ error_code: 'otp_expired' }, { status: 403 });
  await assert.rejects(verify, { status: 400, code: 'VERIFICATION_INVALID' });
  assert.equal(releases, 0);
  for (const status of [429, 503]) {
    provider = () => new Response(null, { status });
    await assert.rejects(verify, { status });
  }
  provider = () => {
    throw new TypeError('Network failure');
  };
  await assert.rejects(verify, { status: 503 });
  assert.equal(releases, 3);
});

test('staff review notifications retain the external review instructions without a buyer link', () => {
  const content = emailContent(
    {
      template: 'staff_payment_review',
      payload: { order: 'sample', amount: 5000, currency: 'JPY' },
    },
    env.SITE_URL,
  );
  for (const body of [content.textContent, content.htmlContent]) {
    assert.match(body, /Review the payment in Stripe/);
    assert.doesNotMatch(body, /View tickets|\/account\/managed/);
  }
});

test('overdue Stripe sessions are closed or settled according to the provider outcome', async (t) => {
  const base = {
    id: 'cs_sample',
    livemode: false,
    client_reference_id: 'sample',
    metadata: {
      order_id: 'sample',
      draft_version: 'draft',
      flow_version: '2',
      environment: 'local',
      event_slug: 'takeoff-tokyo-2027',
    },
    amount_total: 5000,
    currency: 'jpy',
  };
  const recorded = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/process_stripe_event'));
    recorded.push(JSON.parse(options.body).p_data);
    return Response.json({ processed: true });
  });
  const order = { order_id: 'sample', session_id: base.id };
  for (const status of ['expired', 'paid', 'unpaid']) {
    let reads = 0;
    const sessions = {
      async retrieve() {
        reads++;
        return {
          ...base,
          status: reads === 1 ? 'open' : 'complete',
          payment_status: reads === 1 ? 'unpaid' : status,
        };
      },
      async expire() {
        if (status !== 'expired') throw new Error('Checkout completed before expiry');
        return { ...base, status: 'expired', payment_status: 'unpaid' };
      },
    };
    await reconcileTicketSession(env, sessions, order);
    assert.equal(
      recorded.at(-1).type,
      status === 'expired' ? 'checkout.session.expired' : 'checkout.session.completed',
    );
    assert.equal(recorded.at(-1).paymentStatus, status === 'paid' ? 'paid' : 'unpaid');
  }
  const unavailable = {
    retrieve: async () => ({ ...base, status: 'open' }),
    expire: async () => {
      throw new Error('Provider unavailable');
    },
  };
  await assert.rejects(
    () => reconcileTicketSession(env, unavailable, order),
    /Provider unavailable/,
  );
  await assert.rejects(
    () => reconcileTicketSession(env, unavailable, { ...order, order_id: 'different' }),
    /mismatch/,
  );
  assert.equal(recorded.length, 3);
});

test('versioned checkout sends the database expiry to Stripe and only returns the linked session', async (t) => {
  const buyer = crypto.randomUUID(),
    id = crypto.randomUUID(),
    draftVersion = crypto.randomUUID();
  const expiry = '2027-01-10T00:46:00Z';
  let linked = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/auth/v1/user')
      return Response.json({ id: buyer, email_confirmed_at: '2027-01-10' });
    if (path === '/v1/checkout/sessions') {
      const data = new URLSearchParams(options.body);
      assert.equal(data.get('expires_at'), String(Date.parse(expiry) / 1000));
      assert.equal(data.get('metadata[draft_version]'), draftVersion);
      return Response.json({ id: 'cs_example', url: 'https://checkout.example.test/session' });
    }
    const input = JSON.parse(options.body);
    assert.ok(path.endsWith('/ticket_flow'));
    if (input.p_action === 'payment')
      return Response.json({
        id,
        buyer_id: buyer,
        status: 'pending',
        stripe_expires_at: expiry,
        total_amount: 5000,
        buyer_email: 'buyer@example.test',
        items: [{ stripe_price_id: 'price_sample', quantity: 1 }],
      });
    assert.equal(input.p_action, 'link');
    assert.equal(input.p_data.sessionId, 'cs_example');
    linked = true;
    return Response.json({ saved: true });
  });
  const res = await onRequest({
    env: { ...env, STRIPE_SECRET_KEY: 'sk_test_example' },
    request: new Request(env.SITE_URL + '/api/ticket-flow/payment', {
      method: 'POST',
      headers: { Authorization: 'Bearer session' },
      body: JSON.stringify({ id, draftVersion }),
    }),
  });
  assert.equal(res.status, 200);
  assert.ok(linked);
  assert.equal((await res.json()).url, 'https://checkout.example.test/session');
});
