export const id = '00000000-0000-4000-8000-000000000011';

export async function setup(
  page: import('@playwright/test').Page,
  role: string | null = 'admin',
  signedIn = true,
) {
  if (signedIn)
    await page.addInitScript(() => {
      const user = {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'buyer@example.com',
        aud: 'authenticated',
        role: 'authenticated',
        email_confirmed_at: new Date().toISOString(),
        app_metadata: { provider: 'email' },
        user_metadata: {},
        created_at: new Date().toISOString(),
      };
      const token =
        btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })) +
        '.' +
        btoa(
          JSON.stringify({
            sub: user.id,
            exp: Math.floor(Date.now() / 1000) + 3600,
            aud: 'authenticated',
            role: 'authenticated',
          }),
        ) +
        '.test';
      localStorage.setItem(
        'sb-example-auth-token',
        JSON.stringify({
          access_token: token,
          refresh_token: 'test',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          expires_in: 3600,
          token_type: 'bearer',
          user,
        }),
      );
    });
  await page.route('https://example.supabase.co/**', (r) => r.fulfill({ json: {} }));
  await page.route('https://www.youtube.com/**', (r) => r.fulfill({ body: 'Event video' }));
  await page.route('**/api/**', (r) => {
    const p = new URL(r.request().url()).pathname;
    const ticket = {
      id,
      type: 'startup',
      label: 'Startup',
      status: 'active',
      attendee: { full_name: 'Test holder', email: 'buyer@example.com' },
      used: true,
      transferable: false,
      transfer: null,
    };
    const data =
      p === '/api/me'
        ? {
            email: 'buyer@example.com',
            staffRole: role,
            canAccessTickets: true,
            canAccessOrders: true,
            orders: [],
          }
        : p === '/api/me/tickets'
          ? { tickets: [ticket] }
          : p === '/api/ticket-types'
            ? {
                salesEnabled: true,
                types: [{ code: 'startup', label: 'Startup', amount: 3000, currency: 'JPY' }],
                currencies: [{ code: 'JPY', decimals: 0 }],
                sectors: [],
              }
            : p === '/api/admin/tickets'
              ? {
                  tickets: [
                    {
                      ...ticket,
                      code: 'startup',
                      full_name: 'Test holder',
                      email: 'buyer@example.com',
                      payment_status: 'paid',
                      created_at: new Date().toISOString(),
                    },
                  ],
                  hasMore: false,
                }
              : p === `/api/admin/tickets/${id}`
                ? {
                    ...ticket,
                    code: 'startup',
                    full_name: 'Test holder',
                    email: 'buyer@example.com',
                    payment_status: 'paid',
                    checkins: [],
                  }
                : p.endsWith('/qr')
                  ? { credential: 'test-credential' }
                  : p === '/api/admin/discounts'
                    ? { discounts: [] }
                    : p === '/api/admin/ticket-types'
                      ? { ticketTypes: [], salesEnabled: false }
                      : {};
    return r.fulfill({ json: data });
  });
}
