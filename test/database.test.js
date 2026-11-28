import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { canonicalMigrations } from './canonical-migrations.js';
import { sponsorSQL } from '../scripts/sponsor-migrations.mjs';
import { onRequest } from '../functions/api/[[path]].js';

const database = process.env.TEST_DATABASE_URL;
const exec = promisify(execFile);
function sql(query) {
  return execFileSync('psql', [database, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}
async function parallelSql(query) {
  return (
    await exec('psql', [database, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query])
  ).stdout.trim();
}
function literal(value) {
  return "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
}
const buyer = '00000000-0000-4000-8000-000000000001',
  recipient = '00000000-0000-4000-8000-000000000002',
  admin = '00000000-0000-4000-8000-000000000003';
function command(action, user, data = {}) {
  return `select public.ticket_command('${action}',${user ? `'${user}'` : 'null'},${literal(data)})`;
}
function call(action, user, data) {
  return JSON.parse(sql(command(action, user, data)));
}

test(
  'PostgreSQL: fulfillment, transfer, check-in, RLS and outbox transactions',
  { skip: !database },
  async (t) => {
    // Use only a disposable, EMPTY database: this bootstrap mimics Supabase auth.
    sql(`create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
 do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;`);
    for (const migration of canonicalMigrations()) sql(migration);
    sql(sponsorSQL());
    sql(`insert into auth.users values ('${buyer}','buyer@example.com',now()),('${recipient}','recipient@example.com',now()),('${admin}','admin@example.com',now());
 update events set sales_enabled=true,starts_at=now()+interval '1 day',ends_at=now()+interval '3 days';
 insert into event_staff select id,'${admin}','admin' from events;
 insert into ticket_prices(ticket_type_id,amount,currency,stripe_price_id,active) select id,case code when 'startup' then 3000 else 6000 end,'JPY','price_'||code,true from ticket_types where public_purchase;
 update event_days set day=case day when '2027-03-17'::date then (now() at time zone 'Asia/Tokyo')::date else (now() at time zone 'Asia/Tokyo')::date+1 end;`);
    const catalog = JSON.parse(sql(`select ticket_command('catalog',null)`));
    assert.deepEqual(catalog.types.map((t) => t.code).sort(), ['investor', 'startup']);
    assert.throws(() => sql(`set role authenticated; select * from tickets`));
    assert.throws(() => sql(`set role authenticated; select ticket_command('catalog',null)`));
    assert.throws(() =>
      call('order:create', null, {
        name: 'Buyer',
        email: 'buyer@example.com',
        requestKey: crypto.randomUUID(),
        qty: { crew: 1 },
      }),
    );
    const input = {
      name: 'Buyer',
      email: 'buyer@example.com',
      requestKey: crypto.randomUUID(),
      qty: { startup: 2, investor: 1 },
    };
    const [one, two] = await Promise.all([
      parallelSql(command('order:create', null, input)),
      parallelSql(command('order:create', null, input)),
    ]);
    const order = JSON.parse(one);
    assert.equal(order.id, JSON.parse(two).id);
    assert.equal(order.total_amount, 12000);
    assert.equal(order.guest_checkout, true);
    assert.equal(order.buyer_id, null);
    assert.throws(() => call('order:create', null, { ...input, qty: { startup: 1 } }));
    // Exercise the Worker with the actual SQL functions behind the PostgREST boundary.
    const env = {
      APP_ENV: 'local',
      SITE_URL: 'http://localhost',
      SUPABASE_URL: 'http://127.0.0.1',
      SUPABASE_SERVICE_ROLE_KEY: 'test',
      STRIPE_SECRET_KEY: 'sk_test_example',
    };
    const checkoutUrl = 'https://checkout.example.test/session';
    const transport = t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (String(url) === env.SUPABASE_URL + '/rest/v1/rpc/ticket_command') {
        const { p_action, p_user, p_data } = JSON.parse(options.body);
        assert.equal(p_user, null);
        return Response.json(call(p_action, p_user, p_data));
      }
      assert.equal(String(url), 'https://api.stripe.com/v1/checkout/sessions');
      assert.equal(new URLSearchParams(options.body).get('client_reference_id'), order.id);
      return Response.json({ id: 'cs_test', url: checkoutUrl });
    });
    const request = new Request(env.SITE_URL + '/api/create-checkout', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    const response = await onRequest({ request, env });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { orderId: order.id, url: checkoutUrl });
    assert.equal(call('order:create', null, input).stripe_session_id, 'cs_test');
    transport.mock.restore();
    const paid = {
      type: 'checkout.session.completed',
      orderId: order.id,
      sessionId: 'cs_test',
      paymentStatus: 'paid',
      amount: 12000,
      currency: 'jpy',
      paymentIntent: 'pi_test',
    };
    const unsupported = { ...paid, eventId: 'evt_unsupported', type: 'invoice.updated' };
    assert.throws(
      () => sql(`select process_stripe_event(${literal(unsupported)})`),
      /Unsupported checkout event/,
    );
    assert.equal(sql(`select status from orders where id='${order.id}'`), 'pending');
    assert.equal(sql("select count(*) from stripe_events where id='evt_unsupported'"), '0');
    assert.equal(sql('select count(*) from tickets'), '0');
    await Promise.all(
      ['evt_1', 'evt_2'].map((eventId) =>
        parallelSql(`select process_stripe_event(${literal({ ...paid, eventId })})`),
      ),
    );
    assert.equal(sql('select count(*) from tickets'), '3');
    assert.equal(sql("select count(*) from email_outbox where template='purchase'"), '1');
    const tickets = call('tickets:list', buyer);
    assert.equal(tickets.length, 3);
    assert.equal(call('order:get', buyer, { id: order.id }).id, order.id);
    const ticket = tickets.find((t) => t.type === 'startup');
    const scanTicket = tickets.find((t) => t.type === 'investor');
    assert.throws(() => call('qr', buyer, { id: ticket.id }));
    call('attendee:save', buyer, {
      id: ticket.id,
      name: 'Original',
      profile: {
        business_description: 'Old private answers',
        funding_amount: 12345,
        funding_currency: 'USD',
        funding_stage: 'seed',
      },
    });
    const old = call('qr', buyer, { id: ticket.id });
    const transfer = call('transfer:create', buyer, {
      id: ticket.id,
      email: 'recipient@example.com',
      token: 'accept-token',
      tokenHash: 'accept-hash',
    });
    assert.throws(() => call('transfer:accept', buyer, { tokenHash: 'accept-hash' }));
    const accepted = await Promise.allSettled([
      parallelSql(command('transfer:accept', recipient, { tokenHash: 'accept-hash' })),
      parallelSql(command('transfer:accept', recipient, { tokenHash: 'accept-hash' })),
    ]);
    assert.equal(accepted.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(call('tickets:list', recipient)[0].attendee, null);
    assert.equal(sql(`select count(*) from startup_profiles where ticket_id='${ticket.id}'`), '0');
    assert.throws(() => call('qr', buyer, { id: ticket.id }));
    assert.throws(() => call('transfer:cancel', buyer, { transferId: transfer.id }));
    assert.throws(() =>
      sql(
        command('checkin', admin, {
          tokenHash: sql(`select encode(digest('${old.credentialId}','sha256'),'hex')`),
        }),
      ),
    );
    call('attendee:save', recipient, { id: ticket.id, name: 'New holder', profile: {} });
    assert.notEqual(call('qr', recipient, { id: ticket.id }).credentialId, old.credentialId);
    call('attendee:save', buyer, {
      id: scanTicket.id,
      name: 'Investor',
      profile: {
        investment_min: 100,
        investment_max: 200,
        investment_currency: 'EUR',
        leads_deals: false,
        seeking_lps: null,
        sectors: ['fintech', 'climate'],
      },
    });
    assert.throws(() =>
      call('attendee:save', buyer, {
        id: scanTicket.id,
        name: 'Bad',
        profile: { investment_min: 200, investment_max: 100, investment_currency: 'EUR' },
      }),
    );
    assert.equal(
      sql(`select full_name from ticket_attendees where ticket_id='${scanTicket.id}'`),
      'Investor',
    );
    const scanCredential = call('qr', buyer, { id: scanTicket.id });
    const hash = sql(`select encode(digest('${scanCredential.credentialId}','sha256'),'hex')`);
    assert.throws(() => call('checkin', recipient, { tokenHash: hash }));
    const scans = await Promise.all([
      parallelSql(command('checkin', admin, { tokenHash: hash })),
      parallelSql(command('checkin', admin, { tokenHash: hash })),
    ]);
    assert.equal(scans.map(JSON.parse).filter((x) => x.admitted).length, 1);
    assert.throws(() =>
      call('transfer:create', buyer, {
        id: scanTicket.id,
        email: 'recipient@example.com',
        token: 'blocked',
        tokenHash: 'blocked-hash',
      }),
    );
    sql(`update event_days set day=day-1`);
    assert.equal(call('checkin', admin, { tokenHash: hash }).admitted, true);
    assert.equal(
      sql(`select count(*) from ticket_checkins where ticket_id='${scanTicket.id}'`),
      '2',
    );
    // A race between transfer acceptance and first use has only one winner.
    const raceTicket = tickets.find((t) => t.id !== ticket.id && t.id !== scanTicket.id);
    call('attendee:save', buyer, { id: raceTicket.id, name: 'Race', profile: {} });
    const raceCredential = call('qr', buyer, { id: raceTicket.id });
    call('transfer:create', buyer, {
      id: raceTicket.id,
      email: 'recipient@example.com',
      token: 'race-token',
      tokenHash: 'race-hash',
    });
    const raceHash = sql(`select encode(digest('${raceCredential.credentialId}','sha256'),'hex')`);
    const raced = await Promise.allSettled([
      parallelSql(command('checkin', admin, { tokenHash: raceHash })),
      parallelSql(command('transfer:accept', recipient, { tokenHash: 'race-hash' })),
    ]);
    assert.equal(raced.filter((x) => x.status === 'fulfilled').length, 1);
    // Exercise a historical status independently of the current fresh-install constraint.
    const laterPayment = { ...paid, eventId: 'evt_archived_replay' };
    sql(`begin;
      alter table orders drop constraint orders_status_check;
      update orders set status='archived' where id='${order.id}';
      select process_stripe_event(${literal(laterPayment)});
      do $$begin
        if (select status from orders where id='${order.id}') <> 'archived'
          then raise exception 'Historical order was overwritten'; end if;
      end$$;
      rollback;`);
    // Subsequent checkout events cannot reopen a paid order or remove admission.
    sql(
      `select process_stripe_event(${literal({ ...paid, eventId: 'evt_late_expiry', type: 'checkout.session.expired' })})`,
    );
    assert.equal(sql(`select status from orders where id='${order.id}'`), 'paid');
    assert.equal(sql("select count(*) from tickets where status='active'"), '3');
    call('ticket:revoke', admin, { id: scanTicket.id });
    assert.throws(() => call('checkin', admin, { tokenHash: hash }));
    assert.throws(() =>
      call('crew:create', buyer, { name: 'Crew', email: 'recipient@example.com' }),
    );
    const crew = call('crew:create', admin, { name: 'Crew', email: 'recipient@example.com' });
    assert.equal(crew.order_item_id, null);

    // Discount CRUD, eligibility, immutable snapshots and payment-only email attribution.
    assert.throws(() =>
      call('discount:create', buyer, {
        code: 'NOPE',
        maxUses: 1,
        percentage: 20,
        tickets: ['startup'],
      }),
    );
    for (const maxUses of [undefined, null, 0, -1, 1.5, '2', 2147483648])
      assert.throws(() =>
        call('discount:create', admin, {
          code: 'INVALID',
          percentage: 10,
          tickets: ['startup'],
          maxUses,
        }),
      );
    const discount = call('discount:create', admin, {
      code: 'STARTUP20',
      maxUses: 1,
      percentage: 20,
      tickets: ['startup'],
      active: true,
    });
    const quote = call('discount:quote', buyer, {
      discountCode: 'startup20',
      qty: { startup: 2, investor: 1 },
    });
    assert.equal(quote.discountAmount, 1200);
    assert.equal(quote.total, 10800);
    assert.throws(() =>
      call('discount:quote', buyer, { discountCode: 'STARTUP20', qty: { investor: 1 } }),
    );
    assert.throws(() =>
      call('discount:create', admin, {
        code: 'CREW',
        maxUses: 1,
        percentage: 20,
        tickets: ['crew'],
      }),
    );
    const discountedInput = {
      name: 'Buyer',
      requestKey: crypto.randomUUID(),
      qty: { startup: 2, investor: 1 },
      discountCode: 'STARTUP20',
    };
    const contender = { ...discountedInput, requestKey: crypto.randomUUID() };
    const attempts = await Promise.allSettled(
      [discountedInput, contender].map((data) => parallelSql(command('order:create', buyer, data))),
    );
    const winner = attempts.findIndex((attempt) => attempt.status === 'fulfilled');
    assert.notEqual(winner, -1);
    assert.match(attempts[1 - winner].reason.message, /reserved by other checkouts/);
    const discounted = JSON.parse(attempts[winner].value);
    const retry = [discountedInput, contender][winner];
    assert.equal(call('order:create', buyer, retry).id, discounted.id);
    assert.throws(
      () => call('discount:quote', buyer, discountedInput),
      /reserved by other checkouts/,
    );
    assert.equal(discounted.total_amount, 10800);
    assert.equal(discounted.subtotal_amount, 12000);
    assert.equal(call('discount:uses', admin, { id: discount.id }).length, 0);
    call('discount:update', admin, {
      id: discount.id,
      code: 'STARTUP30',
      percentage: 30,
      tickets: ['startup'],
      active: true,
    });
    assert.equal(call('order:create', buyer, retry).total_amount, 10800);
    const discountPaid = {
      eventId: 'evt_discount',
      type: 'checkout.session.completed',
      orderId: discounted.id,
      sessionId: 'cs_discount',
      paymentStatus: 'paid',
      amount: 10800,
      currency: 'jpy',
      paymentIntent: 'pi_discount',
    };
    sql(`select process_stripe_event(${literal(discountPaid)})`);
    assert.throws(
      () => call('discount:quote', buyer, { ...retry, discountCode: 'STARTUP30' }),
      /reached its use limit/,
    );
    const listed = call('discount:list', admin).find((row) => row.id === discount.id);
    assert.equal(listed.max_uses, 1);
    assert.equal(listed.usage_count, 1);
    const usage = call('discount:uses', admin, { id: discount.id });
    assert.equal(usage.length, 1);
    assert.equal(usage[0].email, 'buyer@example.com');
    assert.equal(usage[0].discount_code, 'STARTUP20');
    assert.equal(usage[0].discount_percentage, 20);
    assert.throws(() => call('discount:delete', admin, { id: discount.id }));
    assert.throws(() => sql(`delete from discount_codes where id='${discount.id}'`));
    assert.throws(() => call('discount:uses', recipient, { id: discount.id }));
    sql(
      `select process_stripe_event(${literal({ ...discountPaid, eventId: 'evt_discount_again' })})`,
    );
    assert.equal(call('discount:uses', admin, { id: discount.id }).length, 1);
    assert.equal(call('discount:uses', admin, { id: discount.id })[0].status, 'paid');
    const unused = call('discount:create', admin, {
      code: 'UNUSED',
      maxUses: 1,
      percentage: 10,
      tickets: ['startup', 'investor'],
    });
    call('discount:delete', admin, { id: unused.id });
    assert.throws(() =>
      call('discount:quote', buyer, { discountCode: 'UNUSED', qty: { startup: 1 } }),
    );
    assert.equal(
      call('discount:list', admin).some((d) => d.id === unused.id),
      false,
    );
    assert.notEqual(
      call('discount:create', admin, {
        code: 'UNUSED',
        maxUses: 1,
        percentage: 15,
        tickets: ['investor'],
      }).id,
      unused.id,
    );
    const free = call('discount:create', admin, {
      code: 'FREE',
      maxUses: 1,
      percentage: 100,
      tickets: ['startup'],
    });
    const freeInput = {
      name: 'Buyer',
      requestKey: crypto.randomUUID(),
      qty: { startup: 1 },
      discountCode: 'FREE',
    };
    const abandoned = call('order:create', buyer, freeInput);
    sql(`update orders set created_at = now() - interval '1 hour' where id = '${abandoned.id}'`);
    const pending = call('order:create', buyer, { ...freeInput, requestKey: crypto.randomUUID() });
    const link = (id) =>
      call('order:link', buyer, { id, sessionId: 'cs_hold', url: 'https://example.test/pay' });
    assert.throws(() => link(abandoned.id), /reserved by other checkouts/);
    link(pending.id);
    sql(`update orders set created_at = now() - interval '1 hour' where id = '${pending.id}'`);
    assert.throws(() => call('discount:quote', buyer, freeInput), /reserved by other checkouts/);
    sql(
      `select process_stripe_event(${literal({ type: 'checkout.session.expired', eventId: 'evt_hold_expired', orderId: pending.id, sessionId: 'cs_hold' })})`,
    );
    const freeOrder = call('order:create', buyer, {
      ...freeInput,
      requestKey: crypto.randomUUID(),
    });
    assert.equal(freeOrder.total_amount, 0);
    sql(
      `select process_stripe_event(${literal({ eventId: 'evt_free', type: 'checkout.session.completed', orderId: freeOrder.id, sessionId: 'cs_free', paymentStatus: 'no_payment_required', amount: 0, currency: 'jpy', paymentIntent: null })})`,
    );
    assert.equal(call('discount:uses', admin, { id: free.id }).length, 1);
    assert.throws(() => call('discount:delete', admin, { id: free.id }));
    const typeId = sql("select id from ticket_types where code='startup'");
    const edit = { id: typeId, label: 'Demo Admission', publicPurchase: true };
    const save = (user, data) =>
      JSON.parse(sql(`select save_ticket_catalog_edit('${user}',${literal(data)})`));
    assert.throws(() => save(buyer, edit));
    const prepared = save(admin, edit);
    assert.equal(prepared.amount, 3000);
    assert.throws(() =>
      save(admin, { ...edit, previousPrice: crypto.randomUUID(), stripePriceId: 'price_new' }),
    );
    assert.equal(
      save(admin, { ...edit, previousPrice: prepared.replacesPrice, stripePriceId: 'price_new' })
        .label,
      edit.label,
    );
    const renamedOrder = call('order:create', null, {
      name: 'Demo Buyer',
      email: 'renamed@example.test',
      qty: { startup: 1 },
      requestKey: crypto.randomUUID(),
    });
    assert.equal(renamedOrder.items[0].label, edit.label);
    assert.equal(renamedOrder.items[0].stripe_price_id, 'price_new');
    assert.equal(freeOrder.items[0].stripe_price_id, 'price_startup');
    const jobs = JSON.parse(
      sql("select coalesce(jsonb_agg(to_jsonb(x)),'[]') from claim_emails() x"),
    );
    assert.ok(jobs.length > 0);
    assert.equal(sql('select count(*) from claim_emails()'), '0');
    const job = jobs[0];
    sql(`select finish_email('${job.id}','${crypto.randomUUID()}',null)`);
    assert.equal(sql(`select status from email_outbox where id='${job.id}'`), 'sending');
    sql(`select finish_email('${job.id}','${job.lease_token}',null)`);
    assert.equal(sql(`select status from email_outbox where id='${job.id}'`), 'sent');
    await t.test(
      'manual registrations, email claims, independent edits and resend retries',
      async () => {
        const registration = (action, data, actor = admin) =>
          `select admin_registration('${actor}','${action}',${literal(data)})`;
        const read = (id) =>
          JSON.parse(sql(`select admin_read('${admin}','detail',${literal({ id })})`));
        const input = {
          name: 'Demo Attendee',
          email: 'attendee@example.test',
          type: 'startup',
          requestKey: crypto.randomUUID(),
        };
        assert.throws(() => sql(registration('create', input, buyer)), /Admin required/);
        assert.throws(
          () => sql(`set role authenticated; ${registration('create', input)}`),
          /permission denied/,
        );
        const [first, retry] = await Promise.all(
          [1, 2].map(() => parallelSql(registration('create', input))),
        );
        assert.equal(first, retry);
        const { id } = JSON.parse(first);
        assert.equal(
          sql(`select count(*) from email_outbox where payload->>'ticketId'='${id}'`),
          '0',
        );
        const row = read(id);
        assert.equal(row.email, input.email);
        assert.equal(row.payment_status, 'not_applicable');
        assert.equal(sql(`select request_sign_in('${input.email}','tickets')`), 't');
        assert.throws(() => sql(registration('create', { ...input, type: 'crew' })), /Request key/);
        const newUser = crypto.randomUUID();
        sql(`insert into auth.users values ('${newUser}','${input.email}',now())`);
        assert.equal(call('tickets:list', newUser)[0].id, id);
        const oldCredential = call('qr', newUser, { id }).credentialId;
        const edit = {
          id,
          name: 'Demo Holder',
          email: 'recipient@example.com',
          type: 'investor',
          company: 'Example Company',
          role: 'Guest',
          previousEmail: row.email,
          previousUpdate: row.attendee.updated_at,
        };
        assert.throws(() => sql(registration('edit', edit, recipient)), /Admin required/);
        sql(registration('edit', edit));
        assert.throws(() => sql(registration('edit', edit)), /Registration has changed/);
        assert.equal(read(id).attendee.company, 'Example Company');
        assert.equal(read(id).code, 'investor');
        assert.equal(sql(`select request_sign_in('${input.email}','tickets')`), 'f');
        assert.equal(
          sql(`select revoked_at is not null from ticket_credentials where id='${oldCredential}'`),
          't',
        );
        assert.ok(call('tickets:list', recipient).some((t) => t.id === id));
        const resend = { id, requestKey: crypto.randomUUID(), email: 'ignored@example.test' };
        assert.throws(() => sql(registration('resend', resend, recipient)), /Admin required/);
        for (const data of [resend, resend, { ...resend, requestKey: crypto.randomUUID() }])
          assert.equal(JSON.parse(sql(registration('resend', data))).email, edit.email);
        assert.equal(
          sql(
            `select count(*) from email_outbox where payload->>'ticketId'='${id}' and recipient='${edit.email}'`,
          ),
          '2',
        );

        const batch = { ids: [id, scanTicket.id, id], requestKey: crypto.randomUUID() };
        const jobsFor = (key) =>
          sql(`select count(*) from email_outbox where dedupe_key like '%:${key}'`);
        assert.throws(() => sql(registration('resend_selected', batch, buyer)), /Admin required/);
        for (const ids of [[], Array(101).fill(id), [id, crypto.randomUUID()]]) {
          assert.throws(() => sql(registration('resend_selected', { ...batch, ids })));
          assert.equal(jobsFor(batch.requestKey), '0');
        }
        for (const ids of [batch.ids, [...batch.ids].reverse()]) {
          assert.equal(
            JSON.parse(sql(registration('resend_selected', { ...batch, ids }))).queued,
            2,
          );
        }
        assert.equal(jobsFor(batch.requestKey), '2');
        for (const [ticketId, address] of [
          [id, edit.email],
          [scanTicket.id, 'buyer@example.com'],
        ]) {
          assert.equal(
            sql(
              `select recipient from email_outbox where dedupe_key='registration:${ticketId}:${batch.requestKey}'`,
            ),
            address,
          );
        }
        for (const [ticketId, address] of [
          [ticket.id, 'recipient@example.com'], // Transferred purchase
          [crew.id, 'recipient@example.com'],
          [scanTicket.id, 'buyer@example.com'], // Revoked after check-in
        ]) {
          const result = JSON.parse(
            sql(registration('resend', { id: ticketId, requestKey: crypto.randomUUID() })),
          );
          assert.equal(result.email, address);
        }

        const before = read(scanTicket.id);
        sql(
          registration('edit', {
            ...edit,
            id: scanTicket.id,
            type: 'startup',
            previousEmail: before.email,
            previousUpdate: before.attendee.updated_at,
          }),
        );
        const after = read(scanTicket.id);
        assert.equal(after.code, 'startup');
        assert.equal(after.email, edit.email);
        assert.equal(after.checkins.length, 2);
        for (const scan of after.checkins) {
          const { name, email, type } = scan;
          assert.deepEqual(
            { name, email, type },
            { name: 'Investor', email: 'buyer@example.com', type: 'investor' },
          );
          const filters = { day: scan.day, checkin: 'yes', type, q: name };
          const list = JSON.parse(sql(`select admin_read('${admin}','list',${literal(filters)})`));
          const matched = list.tickets.find((t) => t.id === scanTicket.id);
          assert.deepEqual(matched.admission, { name, email, type });
          assert.equal(matched.email, edit.email);
        }

        // Both jobs were queued and leased before their registrations changed.
        const leased = JSON.parse(sql('select jsonb_agg(to_jsonb(x)) from claim_emails() x'));
        const jobFor = (ticketId) =>
          leased.find((job) => job.dedupe_key === `registration:${ticketId}:${batch.requestKey}`);
        const ready = (job, lease = job.lease_token) =>
          sql(`select registration_email_ready('${job.id}','${lease}')`);
        const active = jobFor(id);
        assert.equal(ready(active, crypto.randomUUID()), 'f');
        assert.equal(ready(active), 't');
        call('ticket:revoke', admin, { id });
        for (const job of [active, jobFor(scanTicket.id)]) {
          assert.equal(ready(job), 'f');
          sql(`select finish_email('${job.id}','${job.lease_token}',null)`);
          assert.equal(sql(`select status from email_outbox where id='${job.id}'`), 'suppressed');
        }
        const guestEmail = 'demo-buyer@example.test';
        const purchase = call('order:create', null, {
          name: 'Demo Buyer',
          email: guestEmail,
          qty: { startup: 2 },
          requestKey: crypto.randomUUID(),
        });
        sql(
          `select process_stripe_event(${literal({ ...paid, eventId: 'evt_demo_guest', sessionId: 'cs_demo_guest', paymentIntent: 'pi_demo_guest', amount: purchase.total_amount, orderId: purchase.id })})`,
        );
        const guestTickets = sql(
          `select t.id from tickets t join order_items i on i.id=t.order_item_id where i.order_id='${purchase.id}' order by t.id`,
        ).split('\n');
        const guest = read(guestTickets[0]);
        assert.equal(
          JSON.parse(sql(registration('resend', { id: guest.id, requestKey: crypto.randomUUID() })))
            .email,
          guestEmail,
        );
        sql(
          registration('edit', {
            ...edit,
            id: guest.id,
            type: guest.code,
            previousEmail: guestEmail,
            previousUpdate: null,
          }),
        );
        const guestUser = crypto.randomUUID();
        sql(`insert into auth.users values ('${guestUser}','${guestEmail}',now())`);
        assert.deepEqual(
          call('tickets:list', guestUser).map((t) => t.id),
          [guestTickets[1]],
        );
        assert.ok(call('tickets:list', recipient).some((t) => t.id === guest.id));
        assert.equal(read(guest.id).purchase.buyer_email, guestEmail);
      },
    );

    await t.test(
      'manual registration status follows successful ticket email delivery to the current recipient',
      () => {
        const read = (id) =>
          JSON.parse(sql(`select admin_read('${admin}','detail',${literal({ id })})`));
        const command = (action, data) =>
          JSON.parse(sql(`select admin_registration('${admin}','${action}',${literal(data)})`));
        const input = {
          name: 'Demo Status Attendee',
          email: 'demo-status@example.test',
          type: 'startup',
          requestKey: crypto.randomUUID(),
        };
        const { id } = command('create', input);
        const listFor = (status) =>
          JSON.parse(
            sql(`select admin_read('${admin}','list',${literal({ status, q: input.email })})`),
          ).tickets.map((t) => t.id);
        assert.equal(read(id).status, 'not_sent');
        assert.equal(read(id).delivery_pending, false);
        assert.deepEqual(listFor('not_sent'), [id]);
        assert.deepEqual(listFor('active'), []);
        assert.equal(read(ticket.id).status, 'active'); // Purchased, with no registration resend.
        const crewId = JSON.parse(
          sql(
            `select issue_crew_ticket('${admin}','Demo Crew','recipient@example.com','${crypto.randomUUID()}')`,
          ),
        ).id;
        assert.equal(read(crewId).status, 'not_sent');

        command('resend_selected', { ids: [id, crewId], requestKey: crypto.randomUUID() });
        assert.equal(read(id).status, 'not_sent');
        assert.equal(read(id).delivery_pending, true);
        const leased = JSON.parse(sql('select jsonb_agg(to_jsonb(x)) from claim_emails() x'));
        const job = leased.find((m) => m.payload.ticketId === id);
        const crewJob = leased.find((m) => m.payload.ticketId === crewId);
        sql(`select finish_email('${crewJob.id}','${crewJob.lease_token}',null)`);
        assert.equal(read(crewId).status, 'active');
        sql(`select finish_email('${job.id}','${job.lease_token}','provider error')`);
        assert.equal(read(id).status, 'not_sent');
        sql(`update email_outbox set available_at=now() where id='${job.id}'`);
        const retry = JSON.parse(
          sql(`select to_jsonb(x) from claim_emails() x where id='${job.id}'`),
        );
        sql(`select finish_email('${job.id}','${job.lease_token}',null)`);
        assert.equal(read(id).status, 'not_sent');
        sql(`select finish_email('${job.id}','${retry.lease_token}',null)`);
        assert.equal(read(id).status, 'active');
        assert.deepEqual(listFor('active'), [id]);
        assert.deepEqual(listFor('not_sent'), []);
        command('resend', { id, requestKey: crypto.randomUUID() });
        assert.equal(read(id).status, 'active');
        assert.equal(read(id).delivery_pending, false);
        command('edit', {
          ...input,
          id,
          email: 'corrected-status@example.test',
          previousEmail: input.email,
          previousUpdate: read(id).attendee.updated_at,
        });
        assert.equal(read(id).status, 'not_sent');
        assert.equal(read(id).delivery_pending, false);
        call('ticket:revoke', admin, { id });
        assert.equal(read(id).status, 'revoked');
      },
    );
  },
);
