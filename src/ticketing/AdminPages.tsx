import { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { TakeoffButton, TakeoffCard, TakeoffInput, useTakeoffToast } from '@takeoff-tokyo/ui';
import { api } from './client';
import { RegistrationTable, type RegistrationRow } from './RegistrationTable';
import { AdminRegistrationActions } from './AdminRegistrationActions';
import { AccessibleModal } from './AccessibleModal';
import { DiscountManager } from './DiscountManager';
import { TicketCatalogManager, type AdminTicketType } from './TicketCatalogManager';
import { Scanner } from './Scanner';
import {
  admissionLabel,
  type AdmissionDetails,
  paymentStatusLabel,
  ticketStatusLabel,
} from './display';
import { SponsorInvoices } from './SponsorInvoices';
const paymentFilters = ['paid', 'needs_review', 'not_applicable'];

function purchaseFields(purchase: Record<string, unknown>) {
  return [
    'order_id',
    'buyer_email',
    'buyer_name',
    'status',
    'total_jpy',
    'discount_code',
    'discount_jpy',
    'paid_at',
  ]
    .filter((key) => Object.hasOwn(purchase, key))
    .map(
      (key) =>
        [key, key === 'status' ? paymentStatusLabel(purchase.status) : purchase[key]] as const,
    );
}

interface Registration extends RegistrationRow {
  attendee?: Record<string, unknown>;
  startup?: Record<string, unknown>;
  investor?: Record<string, unknown>;
  purchase?: Record<string, unknown>;
  checkins?: (AdmissionDetails & { day: string; checked_in_at: string })[];
}
export function AdminPages({ role }: { role: 'admin' | 'checkin' }) {
  const { showToast } = useTakeoffToast();
  const { pathname, search, state } = useLocation();
  const [query, setQuery] = useSearchParams();
  const legacySearch = query.get('q');
  const searchTerm = legacySearch ?? state?.registrationSearch ?? '';
  useEffect(() => {
    if (legacySearch === null) return;
    const filters = new URLSearchParams(search);
    filters.delete('q');
    setQuery(filters, { replace: true, state: { registrationSearch: legacySearch } });
  }, [legacySearch, search, setQuery]);
  const crew = pathname.startsWith('/admin/crew');
  const prices = pathname.includes('ticket-types');
  const scan = pathname.includes('check-in');
  const discounts = pathname.includes('discounts');
  const sponsors = pathname.startsWith('/admin/sponsors');
  const id = pathname.match(/^\/admin\/(?:registrations|crew)\/([^/]+)/)?.[1];
  const [data, setData] = useState<{ tickets: Registration[]; hasMore: boolean } | null>(null);
  const [detail, setDetail] = useState<Registration | null>(null);
  const [types, setTypes] = useState<AdminTicketType[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [crewRequestKey, setCrewRequestKey] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<Registration | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setError('');
    setData(null);
    setDetail(null);
    setRevoke(null);
    if (role !== 'admin' || scan || discounts || prices || sponsors) return;
    let canceled = false;
    const filters = new URLSearchParams(query);
    if (searchTerm) filters.set('q', searchTerm);
    if (crew) filters.set('type', 'crew');
    if (!paymentFilters.includes(filters.get('payment') || '')) filters.delete('payment');
    const path = id ? `/admin/tickets/${id}` : `/admin/tickets?${filters}`;
    let timer: ReturnType<typeof setTimeout>;
    let pollDelay = 2000;
    async function refresh() {
      try {
        let pending: boolean;
        if (id) {
          const ticket = await api<Registration>(path);
          if (canceled) return;
          setDetail(ticket);
          pending = !!ticket.delivery_pending;
        } else {
          const result = await api<{ tickets: Registration[]; hasMore: boolean }>(path);
          if (canceled) return;
          setData(result);
          pending = result.tickets.some((ticket) => ticket.delivery_pending);
        }
        if (pending) {
          timer = setTimeout(refresh, pollDelay);
          pollDelay = Math.min(30000, pollDelay * 2);
        }
      } catch (e) {
        if (!canceled) setError((e as Error).message);
      }
    }
    void refresh();
    return () => {
      clearTimeout(timer);
      canceled = true;
    };
  }, [pathname, search, searchTerm, revision, role]);
  useEffect(() => {
    if (role === 'admin' && !prices && !sponsors)
      void api<{ ticketTypes: AdminTicketType[] }>('/admin/ticket-types')
        .then((r) => setTypes(r.ticketTypes || []))
        .catch((e) => setError(e.message));
  }, [role, prices, sponsors, revision]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      setRevision((v) => v + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (role === 'checkin' && !scan)
    return (
      <p role="alert">
        This account only has access to <Link to="/admin/check-in">Check-in</Link>.
      </p>
    );
  if (scan) return <Scanner />;
  if (discounts) return <DiscountManager />;
  if (prices) return <TicketCatalogManager />;
  if (sponsors) return <SponsorInvoices />;
  const base = crew ? '/admin/crew' : '/admin/registrations';
  return (
    <section className="ticket-form">
      <div className="page-heading">
        <h1>{crew ? 'Crew' : 'Registrations'}</h1>
        {!crew && !id && (
          <AdminRegistrationActions types={types} onSaved={() => setRevision((v) => v + 1)} />
        )}
        {crew && !id && (
          <TakeoffButton variant="cyan" onClick={() => setCrewRequestKey(crypto.randomUUID())}>
            Issue Crew ticket
          </TakeoffButton>
        )}
      </div>
      {error && (
        <div role="alert" className="ticket-error">
          {error}
          <TakeoffButton variant="ghost" onClick={() => setRevision((v) => v + 1)}>
            Retry
          </TakeoffButton>
        </div>
      )}
      {id ? (
        <>
          {!detail && !error ? (
            <p>Loading registration…</p>
          ) : (
            detail && (
              <>
                <Link to={base + search} state={{ registrationSearch: searchTerm }}>
                  ← Back to list
                </Link>
                <TakeoffCard>
                  <h3>{detail.full_name || 'Attendee details incomplete'}</h3>
                  <p>{detail.email}</p>
                  <p>
                    {detail.code} · {ticketStatusLabel(detail.status)} ·{' '}
                    {paymentStatusLabel(detail.payment_status)}
                  </p>
                  <AdminRegistrationActions
                    key={detail.id}
                    ticket={detail}
                    types={types}
                    onSaved={() => setRevision((v) => v + 1)}
                  />
                  <details className="record-reference">
                    <summary>Ticket reference</summary>
                    <code>{detail.id}</code>
                  </details>
                </TakeoffCard>
                {(['attendee', 'startup', 'investor', 'purchase'] as const).map(
                  (key) =>
                    detail[key] && (
                      <TakeoffCard key={key}>
                        <h3>
                          {key === 'purchase'
                            ? 'Purchase summary'
                            : key === 'attendee'
                              ? 'Attendee details'
                              : `${key} questionnaire`}
                        </h3>
                        <dl>
                          {(key === 'purchase'
                            ? purchaseFields(detail.purchase!)
                            : Object.entries(detail[key]!)
                          )
                            .filter(([k]) => k !== 'ticket_id')
                            .map(([k, v]) => (
                              <div key={k}>
                                <dt>{k.replaceAll('_', ' ')}</dt>
                                <dd>
                                  {v === null
                                    ? 'Unanswered'
                                    : typeof v === 'boolean'
                                      ? v
                                        ? 'Yes'
                                        : 'No'
                                      : String(v)}
                                </dd>
                              </div>
                            ))}
                        </dl>
                      </TakeoffCard>
                    ),
                )}
                <TakeoffCard>
                  <h3>Daily check-ins · Tokyo time</h3>
                  {detail.checkins?.length ? (
                    detail.checkins.map((c) => (
                      <p key={c.day}>
                        {c.day} ·{' '}
                        {new Date(c.checked_in_at).toLocaleString('en', { timeZone: 'Asia/Tokyo' })}
                        <br />
                        {admissionLabel(c)}
                      </p>
                    ))
                  ) : (
                    <p>No check-ins recorded.</p>
                  )}
                </TakeoffCard>
                {detail.status !== 'revoked' && (
                  <TakeoffButton variant="danger" onClick={() => setRevoke(detail)}>
                    Revoke ticket
                  </TakeoffButton>
                )}
              </>
            )
          )}
        </>
      ) : (
        <>
          <form
            className="panel-filters"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const q = new URLSearchParams();
              for (const [k, v] of f) if (k !== 'q' && String(v)) q.set(k, String(v));
              setQuery(q, { state: { registrationSearch: String(f.get('q') || '').trim() } });
            }}
            key={JSON.stringify([search, searchTerm])}
          >
            <div className="filter-search">
              <label>
                Search all registrations
                <TakeoffInput
                  name="q"
                  placeholder="Name, email or ticket reference"
                  defaultValue={searchTerm}
                />
              </label>
              <TakeoffButton variant="cyan" type="submit">
                Apply filters
              </TakeoffButton>
              <TakeoffButton variant="ghost" type="button" onClick={() => setQuery({})}>
                Clear filters
              </TakeoffButton>
            </div>
            <details
              className="filter-options"
              open={
                ['type', 'status', 'payment', 'checkin'].some((key) => !!query.get(key)) ||
                undefined
              }
            >
              <summary>Filters</summary>
              <div className="filter-fields">
                {!crew && (
                  <label>
                    Ticket type
                    <select name="type" defaultValue={query.get('type') || ''}>
                      <option value="">All types</option>
                      {types.map((t) => (
                        <option key={t.code} value={t.code}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  Ticket status
                  <select name="status" defaultValue={query.get('status') || ''}>
                    <option value="">All</option>
                    {['not_sent', 'active', 'suspended', 'revoked'].map((v) => (
                      <option key={v} value={v}>
                        {ticketStatusLabel(v)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Payment
                  <select name="payment" defaultValue={query.get('payment') || ''}>
                    <option value="">All</option>
                    {paymentFilters.map((v) => (
                      <option key={v} value={v}>
                        {paymentStatusLabel(v)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Event day
                  <select name="day" defaultValue={query.get('day') || '2027-03-17'}>
                    <option>2027-03-17</option>
                    <option>2027-03-18</option>
                  </select>
                </label>
                <label>
                  Admission
                  <select name="checkin" defaultValue={query.get('checkin') || ''}>
                    <option value="">All</option>
                    <option value="yes">Checked in</option>
                    <option value="no">Not checked in</option>
                  </select>
                </label>
              </div>
            </details>
          </form>
          {!data && !error ? (
            <p>Loading registrations…</p>
          ) : (
            data && (
              <>
                <RegistrationTable
                  key={JSON.stringify([pathname, search, searchTerm])}
                  tickets={data.tickets}
                  onQueued={() => setRevision((v) => v + 1)}
                  base={base}
                  search={search}
                  searchTerm={searchTerm}
                />
                {!data.tickets.length && <p>No registrations match these filters.</p>}
                <div className="ticket-actions table-pagination">
                  <TakeoffButton
                    variant="secondary"
                    disabled={!Number(query.get('offset') || 0)}
                    onClick={() => {
                      const q = new URLSearchParams(query);
                      q.set('offset', String(Math.max(0, Number(q.get('offset') || 0) - 100)));
                      setQuery(q, { state: { registrationSearch: searchTerm } });
                    }}
                  >
                    Previous
                  </TakeoffButton>
                  <span>
                    Page {Math.floor(Number(query.get('offset') || 0) / 100) + 1} ·{' '}
                    {data.tickets.length} records
                  </span>
                  <TakeoffButton
                    variant="secondary"
                    disabled={!data.hasMore}
                    onClick={() => {
                      const q = new URLSearchParams(query);
                      q.set('offset', String(Number(q.get('offset') || 0) + 100));
                      setQuery(q, { state: { registrationSearch: searchTerm } });
                    }}
                  >
                    Next
                  </TakeoffButton>
                </div>
              </>
            )
          )}
        </>
      )}
      <AccessibleModal
        isOpen={crewRequestKey !== null}
        onClose={() => {
          if (!busy) setCrewRequestKey(null);
        }}
        title="Issue Crew ticket"
      >
        <form
          className="ticket-form"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(async () => {
              await api('/admin/crew-tickets', 'POST', {
                requestKey: crewRequestKey,
                name: f.get('name'),
                email: f.get('email'),
              });
              setCrewRequestKey(null);
              showToast({ message: 'Crew ticket issued', type: 'success' });
            });
          }}
        >
          <label>
            Name
            <TakeoffInput name="name" required maxLength={200} />
          </label>
          <label>
            Email
            <TakeoffInput type="email" name="email" required />
          </label>
          {error && <p role="alert">{error}</p>}
          <TakeoffButton variant="cyan" type="submit" disabled={busy}>
            Issue ticket
          </TakeoffButton>
        </form>
      </AccessibleModal>
      <AccessibleModal
        isOpen={!!revoke && revoke.id === id}
        onClose={() => setRevoke(null)}
        title="Revoke ticket?"
      >
        <p>
          Permanently revokes admission for {revoke?.full_name || revoke?.email} (ticket{' '}
          {revoke?.id}).
        </p>
        {error && <p role="alert">{error}</p>}
        <TakeoffButton
          variant="danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (!revoke || revoke.id !== id) return;
              await api(`/admin/tickets/${revoke.id}/revoke`, 'POST', {});
              setRevoke(null);
            })
          }
        >
          Confirm revocation
        </TakeoffButton>
      </AccessibleModal>
    </section>
  );
}
