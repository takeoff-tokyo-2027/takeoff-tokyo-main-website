import { useState } from 'react';
import { TakeoffButton, TakeoffInput, useTakeoffToast } from '@takeoff-tokyo/ui';
import { AccessibleModal } from './AccessibleModal';
import { api } from './client';
import type { AdminTicketType } from './TicketCatalogManager';

interface RegistrationFields {
  id: string;
  code: string;
  email: string;
  full_name: string | null;
  attendee?: Record<string, unknown>;
}

export function AdminRegistrationActions({
  ticket,
  types,
  onSaved,
}: {
  ticket?: RegistrationFields;
  types: AdminTicketType[];
  onSaved: () => void;
}) {
  const { showToast } = useTakeoffToast();
  const [dialog, setDialog] = useState<'form' | 'resend' | null>(null);
  const [requestKey, setRequestKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [type, setType] = useState('');
  const [original, setOriginal] = useState<RegistrationFields>();
  const choices = types.filter((t) => !t.deleted_at || t.code === ticket?.code);
  const title =
    dialog === 'resend' ? 'Resend ticket email' : ticket ? 'Edit registration' : 'Issue new ticket';
  function open(next: 'form' | 'resend') {
    setRequestKey(crypto.randomUUID());
    setError('');
    setOriginal(ticket);
    setType(ticket?.code || '');
    setEmail(ticket?.email || '');
    setDialog(next);
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (dialog === 'resend' && ticket) {
        const result = await api<{ email: string }>(`/admin/tickets/${ticket.id}/resend`, 'POST', {
          requestKey,
        });
        showToast({ message: `Ticket email queued for ${result.email}`, type: 'success' });
      } else {
        const data = Object.fromEntries(new FormData(e.currentTarget));
        if (ticket)
          await api(`/admin/tickets/${ticket.id}`, 'PATCH', {
            ...data,
            previousEmail: original?.email,
            previousUpdate: original?.attendee?.updated_at ?? null,
          });
        else await api('/admin/tickets', 'POST', { ...data, requestKey });
        showToast({
          message: ticket ? 'Registration updated' : 'Ticket issued',
          type: 'success',
        });
      }
      setDialog(null);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="ticket-actions">
        <TakeoffButton variant="cyan" onClick={() => open('form')}>
          {ticket ? 'Edit registration' : 'Issue new ticket'}
        </TakeoffButton>
        {ticket && (
          <TakeoffButton variant="secondary" onClick={() => open('resend')}>
            Resend ticket email
          </TakeoffButton>
        )}
      </div>
      {dialog && (
        <AccessibleModal
          isOpen
          title={title}
          onClose={() => {
            if (!busy) setDialog(null);
          }}
        >
          <form className="ticket-form" onSubmit={submit}>
            {dialog === 'resend' ? (
              <p>Send another ticket email to {ticket?.email}?</p>
            ) : (
              <>
                <label>
                  Full name
                  <TakeoffInput
                    name="name"
                    required
                    maxLength={200}
                    defaultValue={String(
                      ticket?.attendee?.full_name ??
                        (ticket?.full_name === ticket?.email ? '' : (ticket?.full_name ?? '')),
                    )}
                  />
                </label>
                <label>
                  Registered email
                  <TakeoffInput
                    name="email"
                    type="email"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <label>
                  Ticket type
                  <select
                    name="type"
                    required
                    value={type}
                    onChange={(e) => setType(e.target.value)}
                  >
                    <option value="" disabled>
                      Select a ticket type
                    </option>
                    {ticket && !choices.some((t) => t.code === ticket.code) && (
                      <option value={ticket.code}>{ticket.code}</option>
                    )}
                    {choices.map((t) => (
                      <option key={t.id} value={t.code}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Company / fund
                  <TakeoffInput
                    name="company"
                    maxLength={200}
                    defaultValue={String(ticket?.attendee?.company ?? '')}
                  />
                </label>
                <label>
                  Title / role
                  <TakeoffInput
                    name="role"
                    maxLength={200}
                    defaultValue={String(ticket?.attendee?.role ?? '')}
                  />
                </label>
                {ticket &&
                  (email.trim().toLowerCase() !== ticket.email.toLowerCase() ||
                    type !== ticket.code) && (
                    <p>
                      Changing the registered email or ticket type clears the questionnaire and
                      cancels the current QR code and any pending transfer.
                    </p>
                  )}
              </>
            )}
            {error && (
              <p className="ticket-error" role="alert">
                {error}
              </p>
            )}
            <TakeoffButton variant="cyan" type="submit" disabled={busy}>
              {dialog === 'resend' ? 'Send email' : ticket ? 'Save changes' : 'Issue new ticket'}
            </TakeoffButton>
          </form>
        </AccessibleModal>
      )}
    </>
  );
}
