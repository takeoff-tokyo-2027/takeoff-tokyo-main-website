import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import * as contracts from '../contracts/http.js';

const schemas = {};
function reference(name, io = 'output') {
  if (!schemas[name]) {
    const schema = z.toJSONSchema(contracts[name] || contracts.FlowInputs[name], {
      io,
      target: 'draft-2020-12',
    });
    delete schema.$schema;
    schemas[name] = schema;
  }
  return { $ref: '#/components/schemas/' + name };
}
function content(schema) {
  return { 'application/json': { schema } };
}
function operation(operationId, response, { body, status = 200, parameters } = {}) {
  return {
    operationId,
    ...(parameters && { parameters }),
    ...(body && { requestBody: { required: true, content: content(reference(body, 'input')) } }),
    responses: {
      [status]: {
        description: status === 201 ? 'Created' : 'Success',
        content: content(reference(response)),
      },
      default: { description: 'Request failed', content: content(reference('ErrorResponse')) },
    },
  };
}

const info = {
  title: 'Takeoff Tokyo public API',
  version: '1.0.0',
  description: 'Ticket registration, assignment, and public sponsor checkout.',
};
const slug = {
  name: 'slug',
  in: 'path',
  required: true,
  schema: reference('SponsorSlug', 'input'),
};
const paths = {
  ...Object.fromEntries(
    Object.keys(contracts.FlowInputs).map((action) => [
      '/api/ticket-flow/' + action,
      {
        post: operation(
          action + 'TicketFlow',
          { open: 'PublicInvite', payment: 'CheckoutLink' }[action] || 'FlowResponse',
          { body: action },
        ),
      },
    ]),
  ),
  '/api/auth/verify-ticket-code': {
    post: operation('verifyTicketCode', 'TicketSession', { body: 'TicketVerification' }),
  },
  '/api/ticket-flow/bulk/preview': {
    post: {
      ...operation('previewBulkAssignment', 'BulkResult', {
        parameters: ['X-Order-Id', 'Idempotency-Key'].map((name) => ({
          name,
          in: 'header',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
      }),
      requestBody: {
        required: true,
        content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
      },
    },
  },
  '/api/ticket-flow/bulk/confirm': {
    post: operation('confirmBulkAssignment', 'BulkResult', { body: 'BulkConfirmation' }),
  },
  '/api/sponsors/{slug}': {
    parameters: [slug],
    get: operation('getSponsorInvoice', 'PublicInvoice', {
      parameters: [
        {
          name: 'attempt',
          in: 'query',
          description: 'Checkout attempt ID from the payment return URL.',
          schema: { type: 'string', format: 'uuid' },
        },
        {
          name: 'payment',
          in: 'query',
          description: 'Legacy return URL hint, used when attempt is absent.',
          schema: { type: 'string', enum: ['processing'] },
        },
      ],
    }),
  },
  '/api/sponsors/{slug}/views': {
    parameters: [slug],
    post: operation('recordSponsorInvoiceView', 'PublicInvoice'),
  },
  '/api/sponsors/{slug}/checkout': {
    parameters: [slug],
    post: operation('openSponsorCheckout', 'CheckoutLink', { body: 'SponsorCheckout' }),
  },
};

const document = { openapi: '3.1.0', info, paths, components: { schemas } };
const file = new URL('../public/openapi.json', import.meta.url);
const formatted = JSON.stringify(document, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if ((await readFile(file, 'utf8')) !== formatted)
    throw new Error('public/openapi.json is stale. Run npm run openapi:generate.');
} else {
  await writeFile(file, formatted);
}
