import { ticketNotification } from './ticket-notifications.js';
import { renderEmail } from './email-template.js';
import { environment, loopback, databaseSchema } from '../functions/lib/environment.js';
import { rpc, origin } from '../functions/lib/core.js';

export function emailContent(row, site, inviteToken) {
  const links = {
    purchase: {
      subject: 'Your tickets are ready',
      message: 'Payment confirmed. Complete your attendee details to get your QR code.',
      action: 'View tickets',
      path: `/account/tickets?order=${encodeURIComponent(row.payload.orderId || '')}`,
    },
    registration: {
      subject: 'Your Takeoff Tokyo ticket',
      message:
        row.payload.status === 'active'
          ? 'Your ticket is registered to this email address. Sign in with this address to view it.'
          : `Your ticket is ${row.payload.status} and cannot be used for admission.`,
      action: row.payload.status === 'active' ? 'View ticket' : undefined,
      path: `/account/tickets/${encodeURIComponent(row.payload.ticketId || '')}`,
    },
    transfer: {
      subject: 'A ticket is waiting for you',
      message: 'A ticket has been shared with you. Sign in with this email to accept it.',
      action: 'Accept ticket',
      note: 'Accept within 72 hours or before the event starts.',
      path: `/#transfer=${encodeURIComponent(row.payload.token || '')}`,
    },
    accepted: {
      subject: 'Ticket transfer complete',
      message: 'The ticket now belongs to its new holder. The previous QR code no longer works.',
      action: 'View account',
      path: '/account',
    },
    crew: {
      subject: 'Your Crew ticket',
      message: 'Your Crew ticket is ready.',
      action: 'View ticket',
      path: '/account/tickets',
    },
    sponsor: {
      subject: row.payload.needsReview
        ? 'Takeoff Tokyo received your sponsorship payment'
        : 'Your Takeoff Tokyo sponsorship is confirmed',
      note: row.payload.needsReview
        ? 'Our team will review the payment and package details.'
        : undefined,
      message: `Thank you, ${row.payload.name || 'sponsor'}! Payment for ${row.payload.sponsorName} has been received: ${new Intl.NumberFormat('en', { style: 'currency', currency: row.payload.currency || 'JPY' }).format((row.payload.amount || 0) / (row.payload.currency === 'JPY' ? 1 : 100))}.`,
      action: 'View sponsorship invoice',
      path: `/thanks-${encodeURIComponent(row.payload.slug || '')}`,
    },
  };
  const entry = links[row.template] || ticketNotification(row, inviteToken);
  if (!entry) throw new Error('Unknown email template');
  const base = new URL(site);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password)
    throw new Error('Invalid email site URL');
  const url = entry.path ? new URL(entry.path, base.origin).href : undefined;
  const declineUrl = entry.declinePath ? new URL(entry.declinePath, base.origin).href : undefined;
  return {
    subject: entry.subject,
    textContent: `${entry.message}${entry.action ? `\n\n${entry.action}: ${url}` : ''}${declineUrl ? '\n\nDecline invitation: ' + declineUrl : ''}${entry.note ? `\n\n${entry.note}` : ''}\n\nTakeoff Tokyo · March 17–18, 2027`,
    htmlContent: renderEmail({
      title: entry.subject,
      message: entry.message,
      action: entry.action,
      url,
      note: entry.note,
      declineUrl,
      imageUrl: new URL('/images/takeoff-tokyo-logo.png', base.origin).href,
    }),
  };
}
export async function drainOutbox(env) {
  // Validate configuration before leasing any jobs.
  databaseSchema(env);
  const name = environment(env);
  const local = name === 'local';
  console.info('Ticket email delivery started', name);
  if (local && !loopback(env.LOCAL_EMAIL_URL))
    throw new Error('Local email requires a loopback inbox');
  if (!local) {
    for (const key of ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL']) {
      if (!env[key]) throw new Error(`Missing ticket email runtime setting: ${key}`);
    }
  }
  const allowed = (env.STAGING_EMAIL_ALLOWLIST || '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (name === 'staging' && !allowed.length)
    throw new Error('Configure STAGING_EMAIL_ALLOWLIST before running staging emails');
  const site = origin(env);
  async function deliver(row) {
    let error = null;
    try {
      if (row.template === 'registration') {
        const current = await rpc(env, 'registration_email_ready', {
          p_id: row.id,
          p_lease: row.lease_token,
        });
        if (current === false) return;
        if (current !== true) throw new Error('Unable to verify registration email');
      }
      if (name === 'staging' && !allowed.includes(row.recipient.toLowerCase()))
        throw new Error('Recipient is not in staging allowlist');
      let token;
      if (['invite', 'invite_reminder', 'transfer_requested'].includes(row.template)) {
        token = await rpc(env, 'leased_invite_token', { p_id: row.id, p_lease: row.lease_token });
        if (!token) return;
      }
      const content = emailContent(row, site, token);
      const response = await fetch(
        local ? `${env.LOCAL_EMAIL_URL}/api/v1/send` : 'https://api.brevo.com/v3/smtp/email',
        {
          method: 'POST',
          headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify(
            local
              ? {
                  From: { Email: 'tickets@takeoff.local', Name: 'Takeoff Tokyo testing' },
                  To: [{ Email: row.recipient }],
                  Subject: content.subject,
                  Text: content.textContent,
                  HTML: content.htmlContent,
                }
              : {
                  sender: { email: env.BREVO_SENDER_EMAIL, name: 'Takeoff Tokyo' },
                  to: [{ email: row.recipient }],
                  ...content,
                },
          ),
        },
      );
      if (!response.ok) {
        let reason = '';
        try {
          const data = await response.json();
          // Never persist the raw provider message: it can contain recipient details.
          if (typeof data?.code === 'string' && /^[a-z_]{1,80}$/.test(data.code))
            reason = ` (${data.code})`;
          if (typeof data?.message === 'string') {
            if (/ip address/i.test(data.message)) reason += ': IP restriction';
            else if (/key.*not found|invalid.*key/i.test(data.message))
              reason += ': invalid API key';
          }
        } catch {
          // Gateways may return HTML or an empty body.
        }
        throw new Error(`Brevo HTTP ${response.status}${reason}`);
      }
      console.info('Ticket email accepted by provider', row.id);
    } catch (e) {
      error = e.message;
    }
    await rpc(env, 'finish_email', { p_id: row.id, p_lease: row.lease_token, p_error: error });
    if (error) console.error('Email delivery retry', row.id, error);
  }

  // claim_emails leases at most 20 jobs. A full batch can have more due behind it.
  let rows;
  do {
    rows = await rpc(env, 'claim_emails');
    console.info('Ticket email jobs claimed', name, rows.length);
    await Promise.all(rows.map(deliver));
  } while (rows.length === 20);
}
export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(drainOutbox(env));
  },
};
