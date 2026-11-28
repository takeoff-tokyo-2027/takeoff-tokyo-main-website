import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import { sponsorSQL } from '../scripts/sponsor-migrations.mjs';

const database = process.env.TEST_SPONSOR_DATABASE_URL;
const container = process.env.TEST_SPONSOR_DATABASE_CONTAINER;
const execute = promisify(execFile);
const admin = '00000000-0000-4000-8000-000000000001';
const buyer = '00000000-0000-4000-8000-000000000002';
const staff = '00000000-0000-4000-8000-000000000003';
const literal = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
test(
  'sponsor database: role checks, concurrent checkout, immutable payments, outbox and isolation',
  { skip: !database },
  async () => {
    const executable = container ? 'docker' : 'psql';
    const args = [
      ...(container ? ['exec', '--user', 'postgres', container, 'psql'] : []),
      database,
      '-XAt',
      '-v',
      'ON_ERROR_STOP=1',
    ];
    function sql(query) {
      return execFileSync(executable, [...args, '-c', query], {
        timeout: 15000,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    }
    function query(action, data = {}, user = null, schema = 'public') {
      return `select ${schema}.sponsor_command('${action}',${user ? `'${user}'` : 'null'},${literal(data)})`;
    }
    function call(action, data, user = null, schema) {
      return JSON.parse(sql(query(action, data, user, schema)));
    }
    sql(`create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;`);
    for (const file of readdirSync(new URL('../supabase/migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql'))
      .sort())
      sql(readFileSync(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
    sql(`insert into auth.users values ('${admin}','admin@example.test',now()),('${buyer}','buyer@example.test',now()),('${staff}','staff@example.test',now());
    insert into event_staff select id,'${admin}','admin' from events;
    insert into event_staff select id,'${staff}','checkin' from events;`);
    for (const user of [null, buyer, staff]) assert.throws(() => call('list', {}, user));
    assert.throws(() => sql('set role authenticated; select * from sponsor_invoices'));
    assert.throws(() => sql(`set role anon; ${query('public', { slug: 'acme' })}`));
    const input = {
      name: 'Acme',
      slug: 'acme',
      amount: 12550,
      currency: 'USD',
      perks: ['Booth'],
      requestKey: crypto.randomUUID(),
    };
    const inv = call('create', input, admin);
    assert.equal(call('create', input, admin).id, inv.id);
    assert.throws(() => call('create', { ...input, amount: 1 }, admin));
    assert.throws(() => call('create', { ...input, requestKey: crypto.randomUUID() }, admin));
    const checkout = { slug: 'acme', name: 'Buyer', email: 'buyer@example.test' };
    const attempts = await Promise.all(
      [1, 2].map(() =>
        execute(executable, [...args, '-c', query('checkout', checkout)], { timeout: 15000 }).then(
          (r) => JSON.parse(r.stdout),
        ),
      ),
    );
    assert.equal(attempts[0].id, attempts[1].id);
    const attempt = attempts[0];
    assert.throws(() => call('checkout', { ...checkout, email: 'another@example.test' }));
    assert.throws(() => call('update', { ...input, id: inv.id, version: 1, amount: 1 }, admin));
    assert.throws(() => call('delete', { id: inv.id }, admin));
    call('link', {
      id: attempt.id,
      sessionId: 'cs_sponsor',
      url: 'https://checkout.stripe.com/test',
    });
    assert.equal(call('checkout', checkout).checkout_url, 'https://checkout.stripe.com/test');
    const payment = {
      id: attempt.id,
      invoiceId: inv.id,
      sessionId: 'cs_sponsor',
      eventId: 'evt_sponsor',
      type: 'checkout.session.completed',
      paymentStatus: 'paid',
      amount: 12550,
      currency: 'usd',
      paymentIntent: 'pi_sponsor',
    };
    assert.throws(() => call('payment', { ...payment, amount: 1 }));
    assert.equal(call('public', { slug: 'acme' }).status, 'pending');
    call('payment', payment);
    call('payment', payment);
    call('payment', { ...payment, eventId: 'evt_sponsor_duplicate' });
    assert.equal(call('public', { slug: 'acme' }).status, 'paid');
    assert.equal(sql("select count(*) from email_outbox where template='sponsor'"), '1');
    assert.equal(sql('select count(*) from tickets'), '0');
    assert.throws(() => call('delete', { id: inv.id }, admin));
    assert.throws(() => call('checkout', checkout));
    call('view', { slug: 'acme', city: 'Tokyo', country: 'JP' });
    assert.equal(call('views', { id: inv.id }, admin).views[0].city, 'Tokyo');
    assert.equal(call('list', {}, admin).sponsors[0].view_count, 1);
    assert.equal(call('public', { slug: 'acme' }).contact_email, undefined);
    call('refund', { id: attempt.id, paymentIntent: 'pi_sponsor', refunded: 100 });
    assert.equal(call('public', { slug: 'acme' }).status, 'needs_review');
    call('refund', { id: attempt.id, paymentIntent: 'pi_sponsor', refunded: 12550 });
    assert.equal(call('public', { slug: 'acme' }).status, 'refunded');
    call('payment', { ...payment, eventId: 'evt_old_after_refund' });
    assert.equal(call('public', { slug: 'acme' }).status, 'refunded');

    const unpaid = call(
      'create',
      { ...input, slug: 'unpaid', requestKey: crypto.randomUUID() },
      admin,
    );
    assert.throws(() =>
      call('update', { ...input, slug: 'unpaid', id: unpaid.id, version: 2 }, admin),
    );
    call('update', { ...input, slug: 'unpaid', id: unpaid.id, version: 1, amount: 10000 }, admin);
    call('delete', { id: unpaid.id }, admin);
    assert.throws(() => call('public', { slug: 'unpaid' }));

    const asyncInv = call(
      'create',
      { ...input, slug: 'async', requestKey: crypto.randomUUID() },
      admin,
    );
    const asyncAttempt = call('checkout', { ...checkout, slug: 'async' });
    const asyncPayment = {
      ...payment,
      id: asyncAttempt.id,
      invoiceId: asyncInv.id,
      sessionId: 'cs_async',
      eventId: 'evt_async',
      paymentStatus: 'unpaid',
    };
    call('payment', asyncPayment);
    assert.equal(call('public', { slug: 'async' }).status, 'processing');
    call('payment', {
      ...asyncPayment,
      eventId: 'evt_async_failed',
      type: 'checkout.session.async_payment_failed',
    });
    assert.equal(call('public', { slug: 'async' }).status, 'pending');

    // A webhook delivered after an expired attempt was edited cannot silently pay the new package.
    const lateInv = call(
      'create',
      { ...input, slug: 'late', requestKey: crypto.randomUUID() },
      admin,
    );
    const lateAttempt = call('checkout', { ...checkout, slug: 'late' });
    sql(
      `update sponsor_checkout_attempts set expires_at=now()-interval '1 minute' where id='${lateAttempt.id}'`,
    );
    call('update', { ...input, slug: 'late', id: lateInv.id, version: 1, amount: 20000 }, admin);
    call('payment', {
      ...payment,
      id: lateAttempt.id,
      invoiceId: lateInv.id,
      sessionId: 'cs_late',
      eventId: 'evt_late',
    });
    assert.equal(call('public', { slug: 'late' }).status, 'needs_review');
    assert.equal(call('public', { slug: 'late' }).amount, 20000);

    // Render the same baseline into staging, then apply the website-only addition twice.
    sql('create schema staging; create schema staging_private');
    for (const file of readdirSync(new URL('../supabase/migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql') && !f.includes('sponsor'))
      .sort())
      sql(
        readFileSync(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8')
          .replaceAll('ticketing_private', 'staging_private')
          .replaceAll('public.', 'staging.')
          .replaceAll('schema public', 'schema staging')
          .replaceAll("schemaname='public'", "schemaname='staging'")
          .replaceAll('search_path=public', 'search_path=staging'),
      );
    sql(sponsorSQL(true));
    sql(sponsorSQL(true));
    sql(sponsorSQL());
    sql(sponsorSQL());
    sql(`insert into staging.event_staff select id,'${admin}','admin' from staging.events`);
    assert.equal(call('list', {}, admin, 'staging').sponsors.length, 0);
    assert.throws(() => call('public', { slug: 'acme' }, null, 'staging'));
    call('create', { ...input, requestKey: crypto.randomUUID() }, admin, 'staging');
    assert.equal(call('public', { slug: 'acme' }, null, 'staging').status, 'pending');
    assert.equal(call('public', { slug: 'acme' }).status, 'refunded');
  },
);
