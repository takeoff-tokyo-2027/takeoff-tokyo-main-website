import { useState } from 'react';
import { Link } from 'react-router-dom';
import { TakeoffBadge, TakeoffButton, useTakeoffToast } from '@takeoff-tokyo/ui';
import { api } from './client';
import {
  admissionLabel,
  type AdmissionDetails,
  paymentStatusLabel,
  ticketStatusLabel,
} from './display';

export interface RegistrationRow {
  id: string;
  full_name: string | null;
  email: string;
  code: string;
  status: string;
  payment_status: string;
  delivery_pending?: boolean;
  created_at: string;
  admission?: AdmissionDetails | null;
}

export function RegistrationTable({
  tickets,
  base,
  search,
  searchTerm,
  onQueued,
}: {
  tickets: RegistrationRow[];
  base: string;
  search: string;
  searchTerm: string;
  onQueued: () => void;
}) {
  const showAdmission = new URLSearchParams(search).get('checkin') === 'yes';
  const { showToast } = useTakeoffToast();
  const [selectedIds, setSelected] = useState<string[]>([]);
  const selected = selectedIds.filter((id) => tickets.some((ticket) => ticket.id === id));
  const [requestKey, setRequestKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function changeSelection(ids: string[]) {
    setSelected(ids);
    setRequestKey(crypto.randomUUID());
    setError('');
  }
  async function resend() {
    if (busy || !selected.length) return;
    setBusy(true);
    setError('');
    try {
      const { queued } = await api<{ queued: number }>('/admin/tickets/resend', 'POST', {
        ids: selected,
        requestKey,
      });
      showToast({
        message: `${queued} ticket email${queued === 1 ? '' : 's'} queued`,
        type: 'success',
      });
      setSelected([]);
      onQueued();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {tickets.length > 0 && (
        <div className="ticket-actions">
          <label className="ticket-checkbox">
            <input
              type="checkbox"
              disabled={busy}
              ref={(el) => {
                if (el) el.indeterminate = selected.length > 0 && selected.length < tickets.length;
              }}
              checked={selected.length === tickets.length}
              onChange={(e) => changeSelection(e.target.checked ? tickets.map((t) => t.id) : [])}
            />
            Select this page
          </label>
          <TakeoffButton variant="secondary" disabled={busy || !selected.length} onClick={resend}>
            Resend selected emails{selected.length ? ` (${selected.length})` : ''}
          </TakeoffButton>
        </div>
      )}
      {error && (
        <p role="alert" className="ticket-error">
          {error}
        </p>
      )}
      <div className="registration-table">
        <table>
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">Select ticket</span>
              </th>
              {[
                ...(showAdmission
                  ? ['At check-in', 'Current attendee', 'Registered email', 'Current type']
                  : ['Attendee', 'Email', 'Type']),
                'Status',
                'Payment',
                'Created',
                '',
              ].map((s, i) => (
                <th scope="col" key={i}>
                  {s || <span className="visually-hidden">Actions</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tickets.map((t) => (
              <tr key={t.id}>
                <td className="registration-selector">
                  <label className="ticket-checkbox">
                    <input
                      type="checkbox"
                      checked={selected.includes(t.id)}
                      disabled={busy}
                      aria-label={`Select ticket for ${t.full_name || t.email}, ${t.email}`}
                      onChange={(e) =>
                        changeSelection(
                          e.target.checked
                            ? [...selected, t.id]
                            : selected.filter((id) => id !== t.id),
                        )
                      }
                    />
                  </label>
                </td>
                {showAdmission && (
                  <td data-label="At check-in">
                    {t.admission ? admissionLabel(t.admission) : 'Admission details unavailable'}
                  </td>
                )}
                <td data-label="Attendee">{t.full_name || 'Details incomplete'}</td>
                <td data-label="Email">{t.email}</td>
                <td data-label="Type">
                  <TakeoffBadge
                    variant={
                      t.code === 'startup' ? 'cyan' : t.code === 'investor' ? 'pink' : 'neutral'
                    }
                  >
                    {t.code}
                  </TakeoffBadge>
                </td>
                <td data-label="Status">{ticketStatusLabel(t.status)}</td>
                <td data-label="Payment">{paymentStatusLabel(t.payment_status)}</td>
                <td data-label="Created">{new Date(t.created_at).toLocaleDateString()}</td>
                <td>
                  <Link to={`${base}/${t.id}${search}`} state={{ registrationSearch: searchTerm }}>
                    View
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
