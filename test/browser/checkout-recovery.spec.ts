import { expect, test } from '@playwright/test';
import { setup } from './panel-fixtures';

test('a delayed organization response cannot replace the currently displayed members', async ({
  page,
}) => {
  await setup(page);
  await page.route('**/ticket-flow/dashboard', (r) => r.fulfill({ json: { tickets: [] } }));
  await page.route('**/ticket-flow/myOrganizations', (r) =>
    r.fulfill({
      json: ['A', 'B'].map((id) => ({ id, name: 'Example ' + id, role: 'ADMIN', kind: 'STARTUP' })),
    }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/ticket-flow/members', async (r) => {
    const { id } = r.request().postDataJSON();
    if (id === 'A') await gate;
    await r.fulfill({
      json: { members: [{ id, email: id + '@example.test', role: 'MEMBER', active: true }] },
    });
  });
  await page.goto('/account/managed');
  await page.getByRole('button', { name: 'Your organizations' }).click();
  const manage = page.getByRole('button', { name: 'Manage members and profile' });
  const request = page.waitForRequest('**/ticket-flow/members');
  await manage.first().click();
  await request;
  await manage.last().click();
  await expect(page.getByText(/B@example.test/)).toBeVisible();
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/members') && r.request().postDataJSON().id === 'A',
  );
  release();
  await response;
  await expect(page.getByText(/B@example.test/)).toBeVisible();
  await expect(page.getByText(/A@example.test/)).toHaveCount(0);
});

test('CSV preview locks its order and the completed download survives the final assignment', async ({
  page,
}) => {
  await setup(page);
  let completed = false;
  const row = { row: 1, email: 'guest@example.test', ticket_type: 'investor' };
  await page.route('**/ticket-flow/dashboard', (r) =>
    r.fulfill({
      json: {
        tickets: ['A', 'B'].map((id) => ({
          id,
          order_id: id,
          managed: true,
          type: 'investor',
          label: 'Investor',
          state: completed ? 'INVITED' : 'UNASSIGNED',
          actions: completed ? [] : ['assign'],
        })),
      },
    }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const job = { id: 'job-A', rows: [row], remaining: { investor: 0 } };
  await page.route('**/bulk/preview', async (r) => {
    expect(r.request().headers()['x-order-id']).toBe('A');
    await gate;
    await r.fulfill({ json: job });
  });
  await page.route('**/bulk/confirm', async (r) => {
    expect(r.request().postDataJSON().job).toBe(job.id);
    completed = true;
    await r.fulfill({ json: { ...job, completed } });
  });
  await page.goto('/account/managed');
  await page.getByText('Upload CSV', { exact: true }).click();
  await page.getByLabel('Recipient CSV').setInputFiles({
    name: 'guests.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('email,ticket_type\nguest@example.test,investor'),
  });
  await expect(page.getByRole('combobox', { name: 'Order', exact: true })).toBeDisabled();
  release();
  await page.getByRole('button', { name: 'Import valid rows' }).click();
  await expect(page.getByRole('heading', { name: 'Investor · Invited' })).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Download results' })).toBeVisible();
  await expect(page.getByLabel('Recipient CSV')).toBeDisabled();
});

test('resend retries reuse a key and a subsequent intentional resend gets a new key', async ({
  page,
}) => {
  await setup(page);
  const keys: string[] = [];
  await page.route('**/ticket-flow/dashboard', (r) =>
    r.fulfill({
      json: {
        tickets: [
          {
            id: 'ticket',
            managed: true,
            state: 'INVITED',
            type: 'investor',
            label: 'Investor',
            actions: ['resend'],
          },
        ],
      },
    }),
  );
  await page.route('**/ticket-flow/resend', (r) => {
    keys.push(r.request().postDataJSON().requestKey);
    return keys.length === 1
      ? r.fulfill({ status: 503, json: { error: 'Try again' } })
      : r.fulfill({ json: { id: 'ticket' } });
  });
  await page.goto('/account/managed');
  const resend = page.getByRole('button', { name: 'Resend', exact: true });
  const confirm = page.getByRole('button', { name: 'Confirm', exact: true });
  await resend.click();
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Try again');
  await confirm.click();
  await resend.click();
  await confirm.click();
  await expect(resend).toBeVisible();
  expect(keys).toHaveLength(3);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[1]);
});

test('a legacy cancellation after cutover resumes the saved request', async ({ page }) => {
  await setup(page, false);
  const data = {
    name: 'Test Guest',
    email: 'guest@example.test',
    qty: { startup: 1 },
    discountCode: '',
  };
  const key = '11111111-1111-4111-8111-111111111111';
  await page.addInitScript(
    ({ data, key }) =>
      sessionStorage.setItem(
        'takeoff-checkout-request',
        JSON.stringify({ selection: JSON.stringify(data), key }),
      ),
    { data, key },
  );
  await page.route('**/api/ticket-types', (r) =>
    r.fulfill({
      json: { salesEnabled: true, flowVersion: 2, types: [], currencies: [], sectors: [] },
    }),
  );
  await page.route('**/api/create-checkout', (r) =>
    r.fulfill({ json: { url: '/previous-checkout' } }),
  );
  await page.goto('/?checkout=canceled');
  const request = page.waitForRequest('**/api/create-checkout');
  await page.getByRole('button', { name: 'Resume payment' }).click();
  expect((await request).postDataJSON()).toEqual({ ...data, requestKey: key });
});

test('an unresolved payment keeps polling its receipt until fulfillment', async ({ page }) => {
  await setup(page);
  await page.route('**/ticket-flow/dashboard', (r) => r.fulfill({ json: { tickets: [] } }));
  let fulfilled = false;
  await page.route('**/ticket-flow/receipt', (r) =>
    r.fulfill({ json: { status: fulfilled ? 'paid' : 'confirming' } }),
  );
  await page.goto('/account/managed?order=00000000-0000-4000-8000-000000000011');
  await expect(page.getByText('Awaiting payment confirmation.')).toBeVisible();
  await expect(page.getByText('Return to registration')).toHaveCount(0);
  fulfilled = true;
  await expect(page.getByRole('heading', { name: 'Purchase confirmed' })).toBeVisible();
});

test('invite account switching preserves the sign-in form and reports local sign-out errors', async ({
  page,
}) => {
  await setup(page);
  await page.route('**/ticket-flow/open', (r) =>
    r.fulfill({ json: { event: 'Test Conference', sender: 'Test', type: 'Investor' } }),
  );
  await page.route('**/ticket-flow/context', (r) =>
    r.fulfill({
      status: 403,
      json: {
        error: 'Email mismatch',
        code: 'EMAIL_MISMATCH',
        details: { masked_email: 'a***@example.test' },
      },
    }),
  );
  await page.route('**/auth/v1/logout*', (r) => {
    expect(new URL(r.request().url()).searchParams.get('scope')).toBe('local');
    return r.fulfill({ status: 400, json: { message: 'Unable to revoke this session' } });
  });
  await page.goto('/claim#' + 'ab'.repeat(32));
  await page.getByRole('button', { name: 'Switch account' }).click();
  await expect(page.getByRole('alert')).toContainText('Unable to revoke this session');
  await expect(page.getByRole('button', { name: 'Switch account' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /email/i })).toBeVisible();
});
