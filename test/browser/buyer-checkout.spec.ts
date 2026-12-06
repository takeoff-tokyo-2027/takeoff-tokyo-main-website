import { expect, test, type Page } from '@playwright/test';
import { setup } from './panel-fixtures';

async function openSelection(page: Page, signedIn: boolean) {
  await setup(page, signedIn);
  await page.route('**/api/ticket-types', (r) =>
    r.fulfill({
      json: {
        flowVersion: 2,
        salesEnabled: true,
        types: [
          {
            code: 'startup',
            label: 'Startup',
            amount: 3000,
            currency: 'JPY',
            remaining: 10,
            orgTypes: ['STARTUP'],
          },
        ],
        sectors: [],
        currencies: [],
      },
    }),
  );
  await page.goto('/#tickets');
  await page.getByRole('button', { name: 'Get startup ticket' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buy tickets' });
  await expect(dialog.getByLabel('Startup quantity')).toHaveValue('1');
  return dialog;
}

test('a new buyer picks quantities and attendance before email verification', async ({ page }) => {
  const dialog = await openSelection(page, false);
  await expect(dialog.getByLabel('Email', { exact: true })).toHaveCount(0);
  await dialog.getByLabel('Startup quantity').fill('3');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByLabel(/one ticket is for me/).check();
  await expect(dialog.getByRole('button', { name: 'Email me a code' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Edit ticket selection' }).click();
  await expect(dialog.getByLabel('Startup quantity')).toHaveValue('3');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByLabel(/one ticket is for me/)).toBeChecked();
});

for (const attending of [true, false]) {
  test(`payment follows a validated draft for a buyer ${attending ? 'attending' : 'buying only for others'}`, async ({
    page,
  }) => {
    const dialog = await openSelection(page, true);
    const calls: string[] = [];
    await page.route('**/api/ticket-flow/*', async (r) => {
      const action = new URL(r.request().url()).pathname.split('/').pop()!;
      const data = r.request().postDataJSON();
      if (action === 'forms')
        return r.fulfill({
          json: {
            forms: { PERSON_COMMON: [{ key: 'title', kind: 'text', label: 'Job title' }] },
            versions: { TERMS_OF_USE: '1', PROFILE_SHARING: '1' },
            prefill: {},
            sets: {},
            holdsTicket: false,
            deadline: '2027-03-01T00:00Z',
            closesAt: '2027-03-10T00:00Z',
          },
        });
      if (action === 'organizations')
        return r.fulfill({
          json: [
            {
              id: 'test-org',
              name: 'Example Startup',
              kind: 'STARTUP',
              member: true,
              complete: true,
            },
          ],
        });
      calls.push(action);
      if (action === 'reserve') {
        expect(data.qty).toEqual({ startup: 3 });
        return r.fulfill({
          json: {
            id: 'test-order',
            total: 9000,
            now: '2027-01-01T00:00Z',
            expiresAt: '2027-01-01T00:15Z',
          },
        });
      }
      if (action === 'submit') {
        expect(data.draft.attending).toBe(attending);
        expect(data.draft.assignments).toEqual([
          { type: 'startup', email: 'guest@example.test', name: '' },
        ]);
        if (attending && !data.draft.answers.title)
          return r.fulfill({
            status: 400,
            json: {
              error: 'Complete your questionnaire',
              code: 'ANSWERS_INVALID',
              details: { field_errors: [{ path: 'answers.title', code: 'REQUIRED' }] },
            },
          });
        if (attending) {
          expect(data.draft.org.mode).toBe('EXISTING');
          expect(data.draft.consents).toEqual({ TERMS_OF_USE: true, PROFILE_SHARING: true });
        } else expect(data.draft).not.toHaveProperty('answers');
        return r.fulfill({ json: { draftVersion: 'validated' } });
      }
      expect(action).toBe('payment');
      expect(data.draftVersion).toBe('validated');
      return r.fulfill({ json: { url: '/payment-test' } });
    });
    await dialog.getByLabel('Startup quantity').fill('3');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.getByLabel(attending ? /one ticket is for me/ : /buying for others/).check();
    await dialog.getByLabel('Buyer name').fill('Example Buyer');
    await dialog.getByRole('button', { name: 'Reserve tickets' }).click();
    await dialog.getByLabel('Recipient 1 email').fill('guest@example.test');
    if (attending) {
      await dialog.getByRole('button', { name: 'Review order' }).click();
      await expect(dialog.getByRole('alert').first()).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
      await dialog.getByLabel('Organization', { exact: true }).selectOption('test-org');
      await dialog.getByLabel('Job title').fill('Founder');
      await dialog.getByLabel(/terms of use/).check();
      await dialog.getByLabel(/share my networking profile/).check();
    } else await expect(dialog.getByLabel('Job title')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Review order' }).click();
    await expect(dialog.getByRole('heading', { name: 'Review and pay' })).toBeVisible();
    await expect(
      dialog.getByText(
        attending ? /1 for you · 1 invitation · 1 empty/ : /0 for you · 1 invitation · 2 empty/,
      ),
    ).toBeVisible();
    expect(calls).not.toContain('payment');
    await dialog.getByRole('button', { name: 'Pay', exact: true }).click();
    await expect(page).toHaveURL(/\/payment-test$/);
    expect(calls.at(-1)).toBe('payment');
  });
}
