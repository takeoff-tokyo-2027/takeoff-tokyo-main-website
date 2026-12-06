const localTime = (value) =>
  new Date(value).toLocaleString('en-GB', {
    timeZone: 'Asia/Tokyo',
    dateStyle: 'medium',
    timeStyle: 'short',
  }) + ' JST';

export function ticketNotification(row, token) {
  const p = row.payload;
  const account = { path: '/account/managed', action: 'View tickets' };
  if (['invite', 'transfer_requested', 'invite_reminder'].includes(row.template)) {
    if (!token) throw new Error('Missing invitation link');
    return {
      subject:
        row.template === 'invite_reminder'
          ? 'Reminder to claim your ticket'
          : 'Your ticket invitation',
      message: `${p.sender} invited you to ${p.event} with a ${p.type} ticket.${p.org ? ' Suggested organization: ' + p.org + '.' : ''} Claim it by ${localTime(p.expiresAt)}.`,
      action: 'Claim your ticket',
      path: '/claim#' + token,
      declinePath: '/claim?decline=1#' + token,
    };
  }
  if (row.template === 'order_confirmation') {
    const failures = p.conflicts.map((x) => x.email + ' (ticket ' + x.ticket + ')');
    return {
      ...account,
      subject: 'Your ticket purchase is confirmed',
      message: `Payment confirmed. ${p.own ? 'Your admission is ready. ' : ''}${p.sent.length ? 'Invitations sent to ' + p.sent.join(', ') + '. ' : ''}${p.empty} tickets available to assign.${failures.length ? ' These recipients became unavailable: ' + failures.join(', ') + '. Their tickets are empty.' : ''} Pending invitations return to you on ${localTime(p.deadline)}. Final assignment closes on ${localTime(p.closesAt)}.`,
    };
  }
  const messages = {
    staff_payment_review: [
      'Payment requires external review',
      `Order ${p.order} received a payment of ${p.amount} ${p.currency}. No tickets were issued. Review the payment in Stripe for external refund handling.`,
    ],
    transfer_notice: [
      'A transfer was requested',
      'Your ticket remains valid until the recipient accepts the transfer or you check in.',
    ],
    order_payment_review: [
      'Your ticket payment needs review',
      'We received your payment. No tickets were issued. Staff will review the payment and arrange any refund externally.',
    ],
    own_ticket_not_claimed: [
      'Your ticket is available to assign',
      'Your own admission could not be claimed. This ticket is available in your dashboard.',
    ],
    invite_claimed: ['Your invitation was claimed', 'The recipient has claimed their ticket.'],
    invite_declined: [
      'Your invitation was declined',
      'The recipient declined. Check your dashboard for the ticket’s current status.',
    ],
    invite_expired: [
      'Your ticket invitation expired',
      'The invitation has expired. Check your dashboard for the ticket’s current status.',
    ],
    invite_cancelled: [
      'Your invitation was cancelled',
      'This invitation has been cancelled. Its link has expired.',
    ],
    invite_released_notice: [
      'Your invitation was released',
      'The claim deadline passed. Please contact the buyer if you still need a ticket.',
    ],
    invites_released_summary: [
      'Unclaimed tickets returned to you',
      p.closesAt
        ? `${p.count} unclaimed tickets are available again. Assign them by ${localTime(p.closesAt)}.`
        : '',
    ],
    deadline_nudge: [
      'Ticket assignment reminder',
      p.deadline
        ? `You have ${p.empty} empty tickets and ${p.pending} pending invitations. Pending invitations return to you on ${localTime(p.deadline)}.`
        : '',
    ],
    org_member_joined: ['A member joined your organization', `A member joined ${p.org}.`],
    transfer_completed: [
      'Ticket transfer complete',
      'The ticket belongs to its new holder. The old QR code has expired.',
    ],
    ticket_voided: [
      'Ticket cancelled',
      'This ticket has been cancelled. Contact the event team with any questions.',
    ],
  };
  if (messages[row.template]) {
    const [subject, message] = messages[row.template];
    return row.template === 'staff_payment_review'
      ? { subject, message }
      : { ...account, subject, message };
  }
}
