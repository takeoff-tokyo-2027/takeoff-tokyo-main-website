import { onRequest } from '../functions/api/[[path]].js';
import { expireTicketSessions } from '../functions/lib/ticket-sessions.js';
import { drainOutbox } from './email-outbox.js';

function queuesEmail(method, path) {
  return (
    method === 'POST' &&
    (/^\/api\/tickets\/[^/]+\/transfers$/.test(path) ||
      /^\/api\/transfers\/[^/]+\/accept$/.test(path))
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (/^\/admin(?:\/|$)/.test(pathname))
      return Response.json(
        { error: 'Endpoint not found' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const deliverEmail = () => ctx.waitUntil(drainOutbox(env));
      const response = await onRequest({
        request,
        env,
        waitUntil: (task) => ctx.waitUntil(task),
        onPaymentConfirmed: deliverEmail,
      });
      if (response.ok && queuesEmail(request.method, pathname.replace(/\/$/, ''))) {
        // Fulfillment has committed. Email delivery must not delay Stripe's acknowledgement.
        deliverEmail();
      }
      return response;
    }
    if (
      env.APP_ENV === 'production' &&
      ['GET', 'HEAD'].includes(request.method) &&
      [
        'http://takeoff-tokyo.com',
        'http://www.takeoff-tokyo.com',
        'https://www.takeoff-tokyo.com',
      ].includes(url.origin)
    ) {
      return Response.redirect(`https://takeoff-tokyo.com${pathname}${url.search}`, 308);
    }
    return env.ASSETS.fetch(request);
  },
  scheduled(_controller, env, ctx) {
    // Recover pending emails and retry provider failures without another payment event.
    ctx.waitUntil(drainOutbox(env));
    ctx.waitUntil(expireTicketSessions(env));
  },
};
