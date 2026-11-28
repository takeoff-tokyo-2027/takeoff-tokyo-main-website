import { test, expect } from '@playwright/test';
import { id, setup } from './panel-fixtures';

test('public analytics stays out of private pages and registration searches', async ({
  page,
  baseURL,
}) => {
  // Model the production hostname while serving every application request from the local build.
  const origin = 'https://takeoff-tokyo.com';
  await page.route(origin + '/**', async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({ url: new URL(pathname + search, baseURL).href });
    await route.fulfill({ response });
  });
  await setup(page);
  await page.route('https://www.googletagmanager.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  await page.goto(origin);
  await expect(page.locator('#google-analytics')).toHaveCount(1);
  await page.getByRole('link', { name: 'My tickets', exact: true }).first().click();
  await expect(page).toHaveURL(origin + '/account/tickets');
  await expect(page.locator('#google-analytics')).toHaveCount(0);
  await page.goto(origin + '/admin/registrations?q=buyer%40example.test');
  await expect(page.getByPlaceholder('Name, email or ticket reference')).toHaveValue(
    'buyer@example.test',
  );
  await expect(page).toHaveURL(origin + '/admin/registrations');
  await expect(page.locator('#google-analytics')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('retrying a Crew issuance reuses its request key', async ({ page }) => {
  await setup(page);
  const requestKeys: string[] = [];
  await page.route('**/api/admin/crew-tickets', (route) => {
    const { name, email, requestKey } = route.request().postDataJSON();
    expect({ name, email }).toEqual({ name: 'Test Crew', email: 'crew@example.test' });
    requestKeys.push(requestKey);
    if (requestKeys.length === 1)
      return route.fulfill({ status: 503, json: { error: 'Please retry' } });
    return route.fulfill({ status: 201, json: { id } });
  });
  await page.goto('/admin/crew');
  await page.getByRole('button', { name: 'Issue Crew ticket' }).click();
  const modal = page.getByRole('dialog');
  await modal.getByLabel('Name').fill('Test Crew');
  await modal.getByLabel('Email').fill('crew@example.test');
  await modal.getByRole('button', { name: 'Issue ticket' }).click();
  await expect(modal.getByRole('alert')).toHaveText('Please retry');
  await modal.getByRole('button', { name: 'Issue ticket' }).click();
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL(/\/admin\/crew$/);
  expect(requestKeys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(requestKeys[1]).toBe(requestKeys[0]);
});

test('a failed sign-out keeps the current account visible and reports the error', async ({
  page,
}) => {
  await setup(page);
  await page.route('**/auth/v1/logout**', (route) =>
    route.fulfill({
      status: 400,
      json: { code: 'request_failed', message: 'Unable to revoke this session' },
    }),
  );
  await page.goto('/admin/registrations');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('alert')).toContainText('Unable to revoke this session');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('back navigation closes a pending ticket revocation', async ({ page }) => {
  await setup(page);
  await page.goto('/admin/registrations');
  await page.getByRole('link', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: 'Revoke ticket', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Test holder');
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goForward();
  await expect(page.getByRole('button', { name: 'Revoke ticket', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a failed discount report cannot show buyers from the previous report', async ({ page }) => {
  await setup(page);
  const firstId = '00000000-0000-4000-8000-000000000033';
  const nextId = '00000000-0000-4000-8000-000000000034';
  await page.route('**/api/admin/discounts', (route) =>
    route.fulfill({
      json: {
        discounts: [firstId, nextId].map((id, index) => ({
          id,
          code: 'DEMO' + index,
          percentage: 10,
          tickets: ['startup'],
          active: true,
          usage_count: 1,
          deleted_at: null,
        })),
      },
    }),
  );
  await page.route('**/api/admin/discounts/*/uses?*', (route) => {
    if (route.request().url().includes(nextId))
      return route.fulfill({ status: 503, json: { error: 'Report unavailable' } });
    return route.fulfill({
      json: {
        uses: [
          {
            order_id: firstId,
            email: 'buyer@example.test',
            buyer_name: 'Demo Buyer',
            paid_at: '2026-11-01T00:00:00Z',
            discount_percentage: 10,
            discount_amount: 100,
            currency: 'JPY',
            status: 'paid',
          },
        ],
      },
    });
  });
  await page.goto('/admin/discounts/' + firstId);
  await expect(page.getByText('buyer@example.test')).toBeVisible();
  await page.getByRole('link', { name: 'Back to discounts' }).click();
  await page.getByRole('article').filter({ hasText: 'DEMO1' }).getByRole('link').click();
  await expect(page.getByRole('alert')).toContainText('Report unavailable');
  await expect(page.getByText('buyer@example.test')).toHaveCount(0);
});

test('sponsor polling stops after a verified payment', async ({ page }) => {
  await setup(page, null, false);
  await page.clock.install();
  let reads = 0;
  let paid = false;
  await page.route(
    (url) => url.pathname === '/api/sponsors/demo-sponsor',
    (route) => {
      reads++;
      return route.fulfill({
        json: {
          name: 'Demo Sponsor',
          slug: 'demo-sponsor',
          amount: 6000,
          currency: 'JPY',
          perks: [],
          status: paid ? 'paid' : 'processing',
        },
      });
    },
  );
  await page.goto('/thanks-demo-sponsor?payment=processing');
  await expect(page.getByRole('status')).toContainText('processing');
  paid = true;
  await page.clock.fastForward(6000);
  await expect(page.getByRole('status')).toContainText('Paid');
  const verifiedReads = reads;
  await page.clock.fastForward(60000);
  expect(reads).toBe(verifiedReads);
});

test('custom ticket codes that overlap object properties display and contribute to totals', async ({
  page,
}) => {
  await setup(page, null, false);
  await page.route('**/api/ticket-types', (route) =>
    route.fulfill({
      json: {
        salesEnabled: true,
        currencies: [],
        sectors: [],
        types: [{ code: 'constructor', label: 'Demo Pass', amount: 1200, currency: 'JPY' }],
      },
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Get demo pass ticket' }).click();
  await expect(page.getByLabel('Demo Pass quantity', { exact: true })).toHaveValue('0');
  await page.getByRole('button', { name: 'Increase Demo Pass quantity' }).click();
  await expect(page.getByRole('dialog')).toContainText('¥1,200');
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
});

test('historical payment states use a generic label in order history and details', async ({
  page,
}) => {
  await setup(page, null);
  const order = {
    id,
    status: 'archived_example',
    created_at: '2026-11-12T06:00:00Z',
    total_amount: 3000,
  };
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        email: 'buyer@example.com',
        staffRole: null,
        canAccessTickets: false,
        canAccessOrders: true,
        orders: [order],
      },
    }),
  );
  await page.route('**/api/orders/' + id, (route) =>
    route.fulfill({ json: { ...order, items: [], tickets: [] } }),
  );
  await page.goto('/account/orders');
  await page.getByRole('button', { name: /Needs review/ }).click();
  await expect(page.getByRole('heading', { name: /Order .*Needs review/ })).toBeVisible();
  await expect(page.getByText(/archived_example/)).toHaveCount(0);
});

test('historical sponsor payments stay closed to checkout', async ({ page }) => {
  await setup(page, null, false);
  await page.route(
    (url) => url.pathname === '/api/sponsors/demo-sponsor',
    (route) =>
      route.fulfill({
        json: {
          name: 'Demo Sponsor',
          slug: 'demo-sponsor',
          amount: 5000,
          currency: 'JPY',
          perks: [],
          status: 'archived_example',
        },
      }),
  );
  await page.goto('/thanks-demo-sponsor?payment=processing');
  await expect(page.getByRole('status')).toContainText('needs review');
  await expect(page.getByRole('button', { name: 'Continue to secure payment' })).toHaveCount(0);
  await expect(page.getByText(/archived_example/)).toHaveCount(0);
});

test('an admin can create, edit, and resend a registration', async ({ page }) => {
  await setup(page);
  let delivery: 'unsent' | 'sending' | 'sent' = 'unsent';
  let attendee = { full_name: '', email: '', company: '', role: '' };
  await page.route('**/api/admin/ticket-types', (route) =>
    route.fulfill({
      json: {
        ticketTypes: [{ id, code: 'startup', label: 'Startup', deleted_at: null }],
      },
    }),
  );
  await page.route(
    (url) => url.pathname === '/api/admin/tickets',
    (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: {
            tickets: attendee.email
              ? [
                  {
                    id,
                    ...attendee,
                    code: 'startup',
                    status: delivery === 'sent' ? 'active' : 'not_sent',
                    delivery_pending: delivery === 'sending',
                    payment_status: 'not_applicable',
                    created_at: '2026-11-29',
                  },
                ]
              : [],
            hasMore: false,
          },
        });
      const input = route.request().postDataJSON();
      expect(input.type).toBe('startup');
      attendee = { ...attendee, full_name: input.name, email: input.email };
      return route.fulfill({ status: 201, json: { id } });
    },
  );
  await page.route(`**/api/admin/tickets/${id}`, (route) => {
    if (route.request().method() === 'PATCH') {
      const data = route.request().postDataJSON();
      expect(data.previousEmail).toBe(attendee.email);
      attendee = { ...attendee, email: data.email, company: data.company };
      return route.fulfill({ json: { id } });
    }
    return route.fulfill({
      json: {
        id,
        ...attendee,
        attendee,
        code: 'startup',
        status: delivery === 'sent' ? 'active' : 'not_sent',
        delivery_pending: delivery === 'sending',
        payment_status: 'not_applicable',
      },
    });
  });
  await page.route(`**/api/admin/tickets/${id}/resend`, (route) => {
    expect(Object.keys(route.request().postDataJSON())).toEqual(['requestKey']);
    delivery = 'sending';
    return route.fulfill({ status: 202, json: { queued: true, email: attendee.email } });
  });
  await page.goto('/admin/registrations');
  await expect(page.getByText('No registrations match these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Issue new ticket' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Demo Attendee');
  await dialog.getByLabel('Registered email').fill('first@example.test');
  await dialog.getByLabel('Ticket type').selectOption('startup');
  await dialog.getByRole('button', { name: 'Issue new ticket' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/admin\/registrations$/);
  await expect(page.getByRole('cell', { name: 'Not Sent', exact: true })).toBeVisible();
  await page
    .getByRole('row')
    .filter({ hasText: 'Demo Attendee' })
    .getByRole('link', { name: 'View', exact: true })
    .click();
  await page.getByRole('button', { name: 'Edit registration' }).click();
  await expect(dialog.getByLabel('Full name')).toHaveValue('Demo Attendee');
  await dialog.getByLabel('Registered email').fill('updated@example.test');
  await dialog.getByLabel('Company / fund').fill('Example Company');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Example Company', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Resend ticket email' }).click();
  await expect(dialog).toContainText('updated@example.test');
  await dialog.getByRole('button', { name: 'Send email' }).click();
  await expect(page.getByText('Ticket email queued for updated@example.test')).toBeVisible();
  await expect(page.getByText(/startup · Not Sent/)).toBeVisible();
  delivery = 'sent';
  await expect(page.getByText(/startup · Active/)).toBeVisible();
});

test('bulk resend queues only selected registrations and reuses the key on retry', async ({
  page,
}) => {
  await setup(page);
  const tickets = ['One', 'Two', 'Three'].map((name, i) => ({
    id: id.slice(0, -1) + i,
    full_name: 'Demo ' + name,
    email: name.toLowerCase() + '@example.test',
    code: 'startup',
    status: 'active',
    payment_status: 'not_applicable',
    created_at: '2026-11-29',
  }));
  await page.route(
    (url) => url.pathname === '/api/admin/tickets',
    (route) => route.fulfill({ json: { tickets, hasMore: false } }),
  );
  const keys: string[] = [];
  await page.route('**/api/admin/tickets/resend', (route) => {
    const { ids, requestKey } = route.request().postDataJSON();
    expect(ids).toEqual([tickets[0].id, tickets[2].id]);
    keys.push(requestKey);
    return route.fulfill(
      keys.length === 1
        ? { status: 503, json: { error: 'Please retry' } }
        : { status: 202, json: { queued: 2 } },
    );
  });
  await page.goto('/admin/registrations');
  const send = page.getByRole('button', { name: /Resend selected emails/ });
  await expect(send).toBeDisabled();
  const all = page.getByLabel('Select this page');
  await all.check();
  await page.getByLabel(/Select ticket for Demo Two/).uncheck();
  await expect(all).toBeChecked({ indeterminate: true });
  await send.click();
  await expect(page.getByRole('alert')).toContainText('Please retry');
  await send.click();
  await expect(page.getByText('2 ticket emails queued')).toBeVisible();
  expect(keys[1]).toBe(keys[0]);
  await expect(send).toBeDisabled();
  await expect(all).not.toBeChecked();
});
