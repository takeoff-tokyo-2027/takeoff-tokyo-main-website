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
  await page.unrouteAll({ behavior: 'wait' });
});

test('sponsor polling stops after a verified payment', async ({ page }) => {
  await setup(page, false);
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
  await setup(page, false);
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
  await setup(page);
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
  await setup(page, false);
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
