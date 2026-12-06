import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequest } from '../functions/api/[[path]].js';

test('public invoice reads and view receipts return only documented public fields', async (t) => {
  const invoice = {
    name: 'Demo Sponsor',
    slug: 'demo-sponsor',
    amount: 5000,
    currency: 'JPY',
    perks: ['Booth'],
    status: 'pending',
    attempt_status: null,
  };
  const spec = JSON.parse(readFileSync(new URL('../public/openapi.json', import.meta.url)));
  const schema = spec.components.schemas.PublicInvoice;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(invoice).sort());
  let row = {
    ...invoice,
    contact_email: 'staff@example.test',
    request_key: crypto.randomUUID(),
    view_count: 3,
    payment_intent: 'test',
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(row));
  const env = {
    APP_ENV: 'local',
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_SERVICE_ROLE_KEY: 'test',
  };
  async function request(method, suffix = '') {
    return onRequest({
      env,
      request: new Request('http://127.0.0.1:8788/api/sponsors/demo-sponsor' + suffix, { method }),
    });
  }
  for (const [method, suffix] of [
    ['GET', ''],
    ['POST', '/views'],
  ]) {
    const response = await request(method, suffix);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), invoice);
    assert.equal(
      spec.paths['/api/sponsors/{slug}' + suffix][method.toLowerCase()].responses[200].content[
        'application/json'
      ].schema.$ref,
      '#/components/schemas/PublicInvoice',
    );
  }
  row = { ...row, amount: 'invalid' };
  assert.equal((await request('GET')).status, 502);
});
