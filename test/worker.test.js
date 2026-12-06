import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../workers/site.js';
import { branchEnvironment, cloudflareBranch } from '../scripts/cloudflare-build.mjs';

test('production login pages redirect to the accepted HTTPS origin before rendering', async () => {
  const env = {
    APP_ENV: 'production',
    SITE_URL: 'https://takeoff-tokyo.com',
    ASSETS: { fetch: () => new Response('login page') },
  };
  for (const origin of [
    'http://takeoff-tokyo.com',
    'http://www.takeoff-tokyo.com',
    'https://www.takeoff-tokyo.com',
  ]) {
    const path = '/account/tickets?next=%2Faccount';
    const response = await worker.fetch(new Request(origin + path), env);
    assert.equal(response.status, 308);
    const destination = response.headers.get('Location');
    assert.equal(destination, env.SITE_URL + path);
    assert.equal(await (await worker.fetch(new Request(destination), env)).text(), 'login page');
    const login = await worker.fetch(
      new Request(`${env.SITE_URL}/api/auth/request-code`, {
        method: 'POST',
        headers: { Origin: new URL(destination).origin },
        body: '{}',
      }),
      env,
    );
    assert.equal(login.status, 400);
    assert.deepEqual(await login.json(), { error: 'Valid recipient email required' });
  }
});

test('Worker serves frontend paths through its asset binding', async () => {
  for (const path of ['/', '/account/tickets', '/assets/app.js', '/apiary', '/account?next=/api']) {
    const request = new Request(`https://site.example${path}`);
    const response = new Response('frontend');
    assert.equal(
      await worker.fetch(request, {
        ASSETS: {
          fetch: (received) => {
            assert.equal(received, request);
            return response;
          },
        },
      }),
      response,
    );
  }
});

test('Worker keeps API navigation, authentication, and errors out of SPA fallback', async () => {
  const env = {
    SITE_URL: 'https://site.example',
    ASSETS: {
      fetch() {
        assert.fail('API reached static assets');
      },
    },
  };
  for (const path of ['/api', '/api/', '/api/me', '/api/unknown']) {
    const response = await worker.fetch(
      new Request(`https://site.example${path}`, {
        headers: { 'Sec-Fetch-Mode': 'navigate' },
      }),
      env,
    );
    assert.equal(response.status, 401);
    assert.match(response.headers.get('Content-Type'), /application\/json/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.ok((await response.json()).error);
  }
  const foreign = await worker.fetch(
    new Request('https://site.example/api/create-checkout', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
      body: '{}',
    }),
    env,
  );
  assert.equal(foreign.status, 403);
});

test('Worker passes staging bindings to the public catalog RPC', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://example.supabase.co/rest/v1/rpc/ticket_command');
    assert.equal(options.headers['Content-Profile'], 'staging');
    assert.equal(options.headers.apikey, 'test-service-key');
    assert.equal(JSON.parse(options.body).p_action, 'catalog');
    return Response.json({
      salesEnabled: false,
      types: ['crew', 'startup', 'general', 'investor'].map((code) => ({ code })),
    });
  };
  const response = await worker.fetch(new Request('https://dev.example/api/ticket-types'), {
    APP_ENV: 'staging',
    SUPABASE_DB_SCHEMA: 'staging',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    salesEnabled: false,
    types: [{ code: 'startup' }, { code: 'investor' }],
  });
});

test('Workers Builds derives the frontend environment from its CI branch', () => {
  assert.equal(branchEnvironment(cloudflareBranch({ WORKERS_CI_BRANCH: 'main' })), 'production');
  assert.equal(branchEnvironment(cloudflareBranch({ WORKERS_CI_BRANCH: 'dev' })), 'staging');
  assert.equal(branchEnvironment(cloudflareBranch({ CF_PAGES_BRANCH: 'dev' })), 'staging');
  assert.throws(() => cloudflareBranch({ WORKERS_CI_BRANCH: 'main', CF_PAGES_BRANCH: 'dev' }));
  assert.throws(() => branchEnvironment(cloudflareBranch({ WORKERS_CI_BRANCH: 'feature' })));
  assert.throws(() => branchEnvironment(cloudflareBranch({})));
});

test('retired staff pages and APIs return 404 before assets or authentication', async () => {
  for (const path of [
    '/admin',
    '/admin/check-in',
    '/admin/registrations/id',
    '/api/admin',
    '/api/admin/tickets',
    '/api/checkins/',
  ]) {
    for (const headers of [{}, { Authorization: 'Bearer staff' }]) {
      const res = await worker.fetch(
        new Request('https://takeoff-tokyo.com' + path, {
          headers,
          method: path.startsWith('/api') ? 'POST' : 'GET',
        }),
        {},
      );
      assert.equal(res.status, 404, path);
    }
  }
});
test('public OTP rejects staff sign-in before checking eligibility', async () => {
  const res = await worker.fetch(
    new Request('https://takeoff-tokyo.com/api/auth/request-code', {
      method: 'POST',
      body: JSON.stringify({ email: 'staff@example.test', purpose: 'admin' }),
    }),
    {},
  );
  assert.equal(res.status, 400);
});
