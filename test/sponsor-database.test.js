import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { canonicalMigrations } from './canonical-migrations.js';
import { sponsorSQL, websiteMigrations } from '../scripts/sponsor-migrations.mjs';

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
  async (t) => {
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
    const canonical = canonicalMigrations();
    for (const migration of canonical) sql(migration);
    sql(
      readFileSync(
        new URL('../supabase/migrations/' + websiteMigrations[0], import.meta.url),
        'utf8',
      ),
    );
    sql(`insert into auth.users values ('${admin}','admin@example.test',now()),('${buyer}','buyer@example.test',now()),('${staff}','staff@example.test',now());
    insert into event_staff select id,'${admin}','admin' from events;
    insert into event_staff select id,'${staff}','checkin' from events;`);
    for (const user of [null, buyer, staff]) assert.throws(() => call('list', {}, user));
    assert.throws(() => sql('set role authenticated; select * from sponsor_invoices'));
    assert.throws(() => sql(`set role anon; ${query('public', { slug: 'demo-sponsor' })}`));
    const input = {
      name: 'Demo Sponsor',
      slug: 'demo-sponsor',
      amount: 12550,
      currency: 'USD',
      perks: ['Booth'],
      requestKey: crypto.randomUUID(),
    };
    const inv = call('create', input, admin);
    assert.equal(call('create', input, admin).id, inv.id);
    assert.throws(() => call('create', { ...input, amount: 1 }, admin));
    assert.throws(() => call('create', { ...input, requestKey: crypto.randomUUID() }, admin));
    const checkout = { slug: 'demo-sponsor', name: 'Buyer', email: 'buyer@example.test' };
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
    assert.equal(call('public', { slug: 'demo-sponsor' }).status, 'pending');
    call('payment', payment);
    call('payment', payment);
    call('payment', { ...payment, eventId: 'evt_sponsor_duplicate' });
    assert.equal(call('public', { slug: 'demo-sponsor' }).status, 'paid');
    assert.equal(sql("select count(*) from email_outbox where template='sponsor'"), '1');
    assert.equal(sql('select count(*) from tickets'), '0');
    assert.throws(() => call('delete', { id: inv.id }, admin));
    assert.throws(() => call('checkout', checkout));
    call('view', { slug: 'demo-sponsor', city: 'Tokyo', country: 'JP' });
    assert.equal(call('views', { id: inv.id }, admin).views[0].city, 'Tokyo');
    assert.equal(call('list', {}, admin).sponsors[0].view_count, 1);
    assert.equal(call('public', { slug: 'demo-sponsor' }).contact_email, undefined);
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

    // Upgrade an existing installation without losing invoices or changing permissions.
    sql(sponsorSQL());
    assert.equal(call('public', { slug: 'late' }).amount, 20000);
    assert.equal(call('public', { slug: 'demo-sponsor' }).status, 'paid');
    assert.equal(
      sql(
        `select payload->>'needsReview' from email_outbox where dedupe_key='sponsor:${lateAttempt.id}'`,
      ),
      'true',
    );
    assert.equal(
      sql('select count(*) from ticketing_private.website_migrations'),
      String(websiteMigrations.length),
    );
    assert.throws(() => sql(`set role anon; ${query('public', { slug: 'demo-sponsor' })}`));

    // Render the same baseline into staging, then apply the website-only addition twice.
    sql('create schema staging; create schema staging_private');
    for (const file of readdirSync(new URL('../supabase/migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql') && f < '20261128090000')
      .sort())
      sql(
        migration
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
    assert.throws(() => call('public', { slug: 'demo-sponsor' }, null, 'staging'));
    call('create', { ...input, requestKey: crypto.randomUUID() }, admin, 'staging');
    assert.equal(call('public', { slug: 'demo-sponsor' }, null, 'staging').status, 'pending');
    assert.equal(call('public', { slug: 'demo-sponsor' }).status, 'paid');

    for (const schema of ['public', 'staging']) {
      const command = (action, data, user = null) => call(action, data, user, schema);
      const attemptStatus = (id) =>
        sql(`select status from ${schema}.sponsor_checkout_attempts where id='${id}'`);
      function invoice(slug) {
        return command(
          'create',
          {
            ...input,
            name: 'Demo Sponsor',
            slug,
            requestKey: crypto.randomUUID(),
          },
          admin,
        );
      }
      function paymentFor(invoice, attempt, overrides = {}) {
        return {
          ...payment,
          id: attempt.id,
          invoiceId: invoice.id,
          sessionId: `cs_${attempt.id}`,
          paymentIntent: `pi_${attempt.id}`,
          eventId: `evt_${crypto.randomUUID()}`,
          ...overrides,
        };
      }
      function expireLocally(attempt) {
        sql(
          `update ${schema}.sponsor_checkout_attempts set expires_at=now()-interval '1 minute' where id='${attempt.id}'`,
        );
      }

      await t.test(`${schema}: upgrade legacy sponsor statuses and keep payment history`, () => {
        const inv = invoice('demo-legacy-status');
        const attempt = command('checkout', { ...checkout, slug: inv.slug });
        const payment = paymentFor(inv, attempt);
        command('payment', payment);
        const records = [
          ['sponsor_invoices', inv.id],
          ['sponsor_checkout_attempts', attempt.id],
        ];
        const snapshot = () =>
          records.map(([table, id]) =>
            sql(`select to_jsonb(r) - 'status' from ${schema}.${table} r where id='${id}'`),
          );
        const before = snapshot();
        for (const [table, id] of records) {
          const extraStatuses =
            table === 'sponsor_invoices' ? "'needs_review'" : "'failed','expired'";
          sql(`alter table ${schema}.${table} drop constraint ${table}_status_check;
               alter table ${schema}.${table} add constraint ${table}_status_check
                 check (status in ('pending','processing','paid','refunded',${extraStatuses}));
               update ${schema}.${table} set status='refunded' where id='${id}'`);
        }
        const ledger = schema === 'public' ? 'ticketing_private' : 'staging_private';
        sql(
          `delete from ${ledger}.website_migrations where version='20261128105202_sponsor_payment_status.sql'`,
        );
        sql(sponsorSQL(schema === 'staging'));
        sql(sponsorSQL(schema === 'staging'));
        command('payment', { ...payment, eventId: `evt_${crypto.randomUUID()}` });
        assert.deepEqual(snapshot(), before);
        for (const [table, id] of records) {
          assert.equal(
            sql(`select status from ${schema}.${table} where id='${id}'`),
            'needs_review',
          );
          assert.throws(
            () => sql(`update ${schema}.${table} set status='refunded' where id='${id}'`),
            new RegExp(`${table}_status_check`),
          );
        }
        assert.throws(() => command('checkout', { ...checkout, slug: inv.slug }));
        assert.throws(
          () => command('payment', { ...payment, type: 'charge.refunded' }),
          /Unsupported checkout event/,
        );
      });

      await t.test(`${schema}: linked sessions require verified expiry before replacement`, () => {
        const slug = 'demo-linked-expiry';
        const inv = invoice(slug);
        const payer = { ...checkout, slug };
        const first = command('checkout', payer);
        assert.equal(command('public', { slug, legacyReturn: true }).attempt_status, 'pending');
        const sessionId = 'cs_demo_linked';
        command('link', { id: first.id, sessionId, url: 'https://example.test/session' });
        expireLocally(first);
        assert.deepEqual(command('checkout', payer), { verify_session_id: sessionId });
        command('creation_rejected', { id: first.id });
        assert.equal(attemptStatus(first.id), 'pending');
        const second = command('checkout', { ...payer, expiredSessionId: sessionId });
        assert.notEqual(second.id, first.id);
        assert.equal(attemptStatus(first.id), 'expired');
        assert.equal(command('checkout', { ...payer, expiredSessionId: sessionId }).id, second.id);
        command('creation_rejected', { id: second.id });
        assert.equal(attemptStatus(second.id), 'failed');
        assert.equal(command('public', { slug, legacyReturn: true }).attempt_status, null);
        assert.equal(command('public', { slug, attemptId: second.id }).attempt_status, 'failed');
        assert.equal(
          command('public', { slug: 'demo-sponsor', attemptId: second.id }).attempt_status,
          null,
        );
        assert.equal(
          command('list', {}, admin).sponsors.find((i) => i.id === inv.id).checkout_locked,
          false,
        );
      });

      await t.test(`${schema}: published links, delete versions and minimum amount`, () => {
        const slug = 'demo-invoice-link';
        const inv = invoice(slug);
        const edit = { ...input, id: inv.id, slug, version: inv.version };
        assert.throws(
          () => command('update', { ...edit, slug: 'demo-renamed' }, admin),
          /published invoice link/,
        );
        const updated = command('update', { ...edit, amount: 500 }, admin);
        for (const version of [undefined, inv.version]) {
          assert.throws(() => command('delete', { id: inv.id, version }, admin), /Invoice changed/);
        }
        sql(`update ${schema}.sponsor_invoices set amount=49 where id='${inv.id}'`);
        assert.throws(
          () => command('checkout', { ...checkout, slug }),
          /below the payment minimum/,
        );
        assert.equal(
          sql(
            `select count(*) from ${schema}.sponsor_checkout_attempts where invoice_id='${inv.id}'`,
          ),
          '0',
        );
        command('delete', { id: inv.id, version: updated.version }, admin);
        assert.throws(() => invoice(slug));
      });

      await t.test(
        `${schema}: concurrent Crew retries issue one ticket and one email`,
        async () => {
          const key = crypto.randomUUID();
          const issue = (issuer = admin, name = 'Test Crew', requestKey = key) =>
            `select ${schema}.issue_crew_ticket('${issuer}','${name}','buyer@example.test','${requestKey}')`;
          assert.throws(() => sql(issue(buyer)), /Admin required/);
          assert.throws(() => sql(`set role authenticated; ${issue()}`), /permission denied/);
          const results = await Promise.all(
            [1, 2].map(async () => {
              const result = await execute(executable, [...args, '-c', issue()], {
                timeout: 15000,
              });
              return JSON.parse(result.stdout);
            }),
          );
          assert.equal(results[0].id, results[1].id);
          assert.equal(JSON.parse(sql(issue())).id, results[0].id);
          assert.throws(() => sql(issue(admin, 'Different Crew')), /different request/);
          assert.equal(
            sql(`select count(*) from ${schema}.tickets where issuance_source='crew'`),
            '1',
          );
          assert.equal(
            sql(`select count(*) from ${schema}.email_outbox where template='crew'`),
            '1',
          );
          assert.notEqual(
            JSON.parse(sql(issue(admin, 'Test Crew', crypto.randomUUID()))).id,
            results[0].id,
          );
        },
      );

      await t.test(`${schema}: checkout locks expose an expiry only while timing out`, () => {
        const slug = 'checkout-countdown';
        const inv = invoice(slug);
        const listInvoice = () => command('list', {}, admin).sponsors.find((i) => i.id === inv.id);
        const first = command('checkout', { ...checkout, slug });
        assert.equal(listInvoice().checkout_locked, true);
        assert.equal(Date.parse(listInvoice().checkout_expires_at), Date.parse(first.expires_at));
        assert.equal(command('public', { slug }).checkout_expires_at, undefined);

        expireLocally(first);
        assert.equal(listInvoice().checkout_locked, false);
        assert.equal(listInvoice().checkout_expires_at, null);

        const replacement = command('checkout', { ...checkout, slug });
        assert.equal(
          Date.parse(listInvoice().checkout_expires_at),
          Date.parse(replacement.expires_at),
        );
        command('payment', paymentFor(inv, first, { paymentStatus: 'unpaid' }));
        assert.equal(listInvoice().checkout_locked, true);
        assert.equal(listInvoice().checkout_expires_at, null);
      });

      await t.test(`${schema}: unpaid completions cannot revive failed or expired attempts`, () => {
        for (const terminal of ['failed', 'expired']) {
          const slug = `terminal-${terminal}`;
          const inv = invoice(slug);
          const attempt = command('checkout', { ...checkout, slug });
          const event = paymentFor(inv, attempt, { paymentStatus: 'unpaid' });
          const failure = {
            ...event,
            type:
              terminal === 'failed'
                ? 'checkout.session.async_payment_failed'
                : 'checkout.session.expired',
          };
          command('payment', failure);
          const lateCompletion = { ...event, eventId: `evt_${crypto.randomUUID()}` };
          command('payment', lateCompletion);
          command('payment', lateCompletion);
          assert.equal(attemptStatus(attempt.id), terminal);
          assert.equal(command('public', { slug }).status, 'pending');
          command('update', { ...input, slug, id: inv.id, version: 1 }, admin);
          const retry = command('checkout', { ...checkout, slug });
          assert.notEqual(retry.id, attempt.id);
          command(
            'payment',
            paymentFor(inv, retry, { type: failure.type, paymentStatus: 'unpaid' }),
          );
          command('delete', { id: inv.id, version: 2 }, admin);
        }
      });

      await t.test(
        `${schema}: verified success still fulfills a terminal attempt exactly once`,
        () => {
          const slug = 'late-success';
          const inv = invoice(slug);
          const attempt = command('checkout', { ...checkout, slug });
          command(
            'payment',
            paymentFor(inv, attempt, {
              type: 'checkout.session.async_payment_failed',
              paymentStatus: 'unpaid',
            }),
          );
          const success = paymentFor(inv, attempt, {
            type: 'checkout.session.async_payment_succeeded',
          });
          command('payment', success);
          command('payment', success);
          assert.equal(command('public', { slug }).status, 'paid');
          assert.equal(
            sql(
              `select count(*) from ${schema}.email_outbox where dedupe_key='sponsor:${attempt.id}'`,
            ),
            '1',
          );
        },
      );

      await t.test(`${schema}: delayed failures cannot reopen another processing checkout`, () => {
        for (const type of ['checkout.session.expired', 'checkout.session.async_payment_failed']) {
          const slug = type.endsWith('expired') ? 'overlap-expired' : 'overlap-failed';
          const inv = invoice(slug);
          const first = command('checkout', { ...checkout, slug });
          expireLocally(first);
          const second = command('checkout', { ...checkout, slug });
          command('payment', paymentFor(inv, second, { paymentStatus: 'unpaid' }));
          command('payment', paymentFor(inv, first, { type, paymentStatus: 'unpaid' }));
          assert.equal(command('public', { slug }).status, 'processing');
          assert.equal(attemptStatus(second.id), 'processing');
          assert.throws(() => command('checkout', { ...checkout, slug }));
          assert.throws(() => command('update', { ...input, slug, id: inv.id, version: 1 }, admin));
          assert.throws(() => command('delete', { id: inv.id }, admin));
          // Checkout also defends against an inconsistent invoice status left by older code.
          sql(`update ${schema}.sponsor_invoices set status='pending' where id='${inv.id}'`);
          assert.throws(() => command('checkout', { ...checkout, slug }));
          sql(`update ${schema}.sponsor_invoices set status='processing' where id='${inv.id}'`);
          command(
            'payment',
            paymentFor(inv, second, {
              type: 'checkout.session.async_payment_failed',
              paymentStatus: 'unpaid',
            }),
          );
          assert.equal(command('public', { slug }).status, 'pending');
          assert.notEqual(command('checkout', { ...checkout, slug }).id, second.id);
        }
      });

      await t.test(`${schema}: unsupported operations and events leave payments untouched`, () => {
        const slug = 'demo-checkout-events';
        const inv = invoice(slug);
        const attempt = command('checkout', { ...checkout, slug });
        const other = paymentFor(inv, attempt, { type: 'invoice.updated' });
        assert.throws(() => command('payment', other), /Unsupported checkout event/);
        assert.throws(() => command('unknown', { id: inv.id }, admin), /Unknown sponsor operation/);
        assert.equal(
          sql(`select count(*) from ${schema}.stripe_events where id='${other.eventId}'`),
          '0',
        );
        assert.equal(attemptStatus(attempt.id), 'pending');
        command('payment', paymentFor(inv, attempt));
        assert.equal(command('public', { slug }).status, 'paid');
      });

      await t.test(`${schema}: definitively rejected sessions unlock invoice editing`, () => {
        const slug = 'demo-rejected-checkout';
        const inv = invoice(slug);
        const attempt = command('checkout', { ...checkout, slug });
        assert.throws(() =>
          sql(`set role anon; select ${schema}.release_sponsor_checkout('${attempt.id}')`),
        );
        sql(`select ${schema}.release_sponsor_checkout('${attempt.id}')`);
        assert.equal(attemptStatus(attempt.id), 'failed');
        command('update', { ...input, slug, id: inv.id, version: 1 }, admin);
      });

      await t.test(`${schema}: later success cannot clear review of an edited invoice`, () => {
        for (const order of ['old-first', 'new-first']) {
          const slug = `edited-payments-${order}`;
          const inv = invoice(slug);
          const oldAttempt = command('checkout', { ...checkout, slug });
          expireLocally(oldAttempt);
          command('update', { ...input, slug, id: inv.id, version: 1, amount: 20000 }, admin);
          const newAttempt = command('checkout', { ...checkout, slug });
          const oldPayment = paymentFor(inv, oldAttempt);
          const newPayment = paymentFor(inv, newAttempt, { amount: 20000 });
          if (order === 'old-first') {
            command('payment', oldPayment);
            assert.equal(command('public', { slug }).status, 'needs_review');
            assert.equal(
              sql(`select paid_at is null from ${schema}.sponsor_invoices where id='${inv.id}'`),
              't',
            );
            command('payment', newPayment);
          } else {
            command('payment', newPayment);
            command('payment', oldPayment);
          }
          assert.equal(command('public', { slug }).status, 'needs_review');
          assert.equal(
            sql(
              `select payload->>'needsReview' from ${schema}.email_outbox where dedupe_key='sponsor:${oldAttempt.id}'`,
            ),
            'true',
          );
          assert.equal(command('public', { slug }).amount, 20000);
          assert.equal(
            sql(
              `select count(*) from ${schema}.sponsor_checkout_attempts where invoice_id='${inv.id}' and status='paid'`,
            ),
            '2',
          );
          command('payment', { ...newPayment, eventId: `evt_${crypto.randomUUID()}` });
          assert.equal(command('public', { slug }).status, 'needs_review');
          assert.throws(() => command('checkout', { ...checkout, slug }));
        }
      });

      await t.test(
        `${schema}: the forward migration replaces earlier routines without modifying payments`,
        () => {
          const slug = 'demo-legacy-payment';
          const inv = invoice(slug);
          const attempt = command('checkout', { ...checkout, slug });
          command('payment', paymentFor(inv, attempt));
          const privateSchema = schema === 'public' ? 'ticketing_private' : 'staging_private';
          const before = sql(
            `select to_jsonb(i) from ${schema}.sponsor_invoices i where id='${inv.id}'`,
          );
          // Public already had the Checkout-only migration when safeguards arrived.
          // Staging had the earlier safeguards before the Checkout-only migration.
          const missingVersion =
            schema === 'public'
              ? '20261128090004_sponsor_checkout_safeguards.sql'
              : '20261128090417_checkout_only_events.sql';
          sql(`delete from ${privateSchema}.website_migrations where version in
            ('${missingVersion}','20261128090418_sponsor_checkout_safeguards.sql');
            create or replace function ${schema}.sponsor_command(p_action text,p_user uuid default null,p_data jsonb default '{}')
            returns jsonb language sql as $$select '{}'::jsonb$$;`);
          if (schema === 'staging')
            sql(`create or replace function ${privateSchema}.process_stripe_event(p_data jsonb)
              returns jsonb language sql as $$select '{}'::jsonb$$;`);
          sql(sponsorSQL(schema === 'staging'));
          assert.equal(
            sql(`select to_jsonb(i) from ${schema}.sponsor_invoices i where id='${inv.id}'`),
            before,
          );
          assert.throws(() => command('unknown', { id: inv.id }), /Unknown sponsor operation/);
          assert.throws(
            () => sql(`select ${schema}.process_stripe_event('{"type":"invoice.updated"}')`),
            /Unsupported checkout event/,
          );
          assert.equal(command('public', { slug, attemptId: attempt.id }).attempt_status, 'paid');
          assert.equal(attemptStatus(attempt.id), 'paid');
          // Older installations can contain status values outside the current schema.
          // Keep those rows intact when a checkout notification is redelivered.
          const replay = paymentFor(inv, attempt);
          sql(`begin;
          alter table ${schema}.sponsor_invoices drop constraint sponsor_invoices_status_check;
          alter table ${schema}.sponsor_checkout_attempts drop constraint sponsor_checkout_attempts_status_check;
          update ${schema}.sponsor_invoices set status='archived' where id='${inv.id}';
          update ${schema}.sponsor_checkout_attempts set status='archived' where id='${attempt.id}';
          ${query('payment', replay, null, schema)};
          do $$begin
            if (select status from ${schema}.sponsor_invoices where id='${inv.id}') <> 'archived'
              or (select status from ${schema}.sponsor_checkout_attempts where id='${attempt.id}') <> 'archived'
              then raise exception 'Historical payment was overwritten'; end if;
          end$$;
          rollback;`);
        },
      );
    }
  },
);
