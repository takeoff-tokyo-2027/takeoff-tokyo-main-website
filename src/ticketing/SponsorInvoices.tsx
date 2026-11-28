import { useEffect, useState } from 'react';
import { TakeoffBadge, TakeoffButton, TakeoffCard, TakeoffInput } from '@takeoff-tokyo/ui';
import { AccessibleModal } from './AccessibleModal';
import { api, money, toMinor, fromMinor } from './client';

export interface Sponsor {
  name: string;
  slug: string;
  amount: number;
  currency: string;
  perks: string[];
  status: string;
}
interface Invoice extends Sponsor {
  id: string;
  request_key: string;
  version: number;
  contact_email: string | null;
  created_at: string;
  paid_at: string | null;
  view_count: number;
  checkout_locked: boolean;
}
interface View {
  viewed_at: string;
  city: string;
  country: string;
}
const link = (slug: string) => `${window.location.origin}/thanks-${slug}`;

export function SponsorInvoices() {
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [editing, setEditing] = useState<Invoice | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<Invoice | null>(null);
  const [logs, setLogs] = useState<{ name: string; rows: View[] } | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('JPY');
  const [perks, setPerks] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [requestKey, setRequestKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    const data = await api<{ sponsors: Invoice[] }>('/admin/sponsors');
    setInvoices(data.sponsors);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function edit(invoice: Invoice | null) {
    setEditing(invoice);
    setName(invoice?.name || '');
    setSlug(invoice?.slug || '');
    setCurrency(invoice?.currency || 'JPY');
    setAmount(invoice ? fromMinor(invoice.amount, invoice.currency) : '');
    setPerks(invoice?.perks.join('\n') || '');
    setContactEmail(invoice?.contact_email || '');
    setRequestKey(invoice?.request_key || crypto.randomUUID());
    setError('');
    setOpen(true);
  }
  const errorMessage = error && (
    <p role="alert" className="ticket-error">
      {error}
    </p>
  );
  return (
    <section className="ticket-form">
      <div className="page-heading">
        <h1>Sponsor Invoice</h1>
        <div className="ticket-actions">
          <TakeoffButton variant="secondary" disabled={busy} onClick={() => void run(load)}>
            Refresh
          </TakeoffButton>
          <TakeoffButton variant="cyan" disabled={busy} onClick={() => edit(null)}>
            Create sponsor invoice
          </TakeoffButton>
        </div>
      </div>
      <p>
        Create a custom link to a sponsorship package. Paid invoices are read-only. Open checkouts
        lock edits for up to 31 minutes.
      </p>
      {!open && !deleting && !logs && errorMessage}
      {notice && <p role="status">{notice}</p>}
      {invoices === null ? (
        <p>Loading invoices…</p>
      ) : !invoices.length ? (
        <p>No sponsor invoices yet.</p>
      ) : (
        <div className="ticket-grid">
          {invoices.map((invoice) => (
            <TakeoffCard key={invoice.id} className="ticket-card">
              <div className="page-heading">
                <h2>{invoice.name}</h2>
                <TakeoffBadge variant={invoice.status === 'paid' ? 'success' : 'warning'}>
                  {invoice.status.replaceAll('_', ' ')}
                </TakeoffBadge>
              </div>
              <p>{money(invoice.amount, invoice.currency)}</p>
              <ul>
                {invoice.perks.map((perk, i) => (
                  <li key={i}>{perk}</li>
                ))}
              </ul>
              {invoice.contact_email && <p>Contact: {invoice.contact_email}</p>}
              <p>
                Created {new Date(invoice.created_at).toLocaleString()}
                {invoice.paid_at && ` · Paid ${new Date(invoice.paid_at).toLocaleString()}`}
              </p>
              <a
                className="sponsor-link"
                href={link(invoice.slug)}
                target="_blank"
                rel="noreferrer"
              >
                {link(invoice.slug)}
              </a>
              {invoice.checkout_locked && (
                <p>Checkout in progress. Refresh after payment or expiry.</p>
              )}
              <div className="ticket-actions">
                <TakeoffButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await navigator.clipboard.writeText(link(invoice.slug));
                      setNotice('Sponsor link copied');
                    })
                  }
                >
                  Copy link
                </TakeoffButton>
                <TakeoffButton
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const data = await api<{ views: View[] }>(
                        `/admin/sponsors/${invoice.id}/views`,
                      );
                      setLogs({ name: invoice.name, rows: data.views });
                    })
                  }
                >
                  {invoice.view_count} {invoice.view_count === 1 ? 'view' : 'views'}
                </TakeoffButton>
                {invoice.status === 'pending' && (
                  <>
                    <TakeoffButton
                      variant="secondary"
                      disabled={busy || invoice.checkout_locked}
                      onClick={() => edit(invoice)}
                    >
                      Edit
                    </TakeoffButton>
                    <TakeoffButton
                      variant="danger"
                      disabled={busy || invoice.checkout_locked}
                      onClick={() => {
                        setError('');
                        setDeleting(invoice);
                      }}
                    >
                      Delete
                    </TakeoffButton>
                  </>
                )}
              </div>
            </TakeoffCard>
          ))}
        </div>
      )}
      <AccessibleModal
        isOpen={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title={editing ? 'Edit sponsor invoice' : 'Create sponsor invoice'}
      >
        <form
          className="ticket-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api(
                `/admin/sponsors${editing ? `/${editing.id}` : ''}`,
                editing ? 'PATCH' : 'POST',
                {
                  name,
                  slug,
                  amount: toMinor(amount, currency),
                  currency,
                  perks: perks
                    .split('\n')
                    .map((v) => v.trim())
                    .filter(Boolean),
                  contactEmail,
                  requestKey,
                  ...(editing ? { version: editing.version } : {}),
                },
              );
              setOpen(false);
              setNotice(editing ? 'Sponsor invoice updated' : 'Sponsor invoice created');
              await load();
            });
          }}
        >
          <label>
            Sponsor name
            <TakeoffInput
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            URL slug
            <TakeoffInput
              required
              pattern="[a-z0-9][a-z0-9_\-]{0,79}"
              maxLength={80}
              placeholder="acme"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </label>
          <p className="sponsor-link">{link(slug || 'your-sponsor')}</p>
          <label>
            Currency
            <select
              aria-label="Currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {['JPY', 'USD', 'EUR'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Amount ({currency}, {currency === 'JPY' ? 'whole yen' : 'major units, e.g. 125.50'})
            <TakeoffInput
              required
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            Package perks (one per line, up to 30)
            <textarea rows={5} value={perks} onChange={(e) => setPerks(e.target.value)} />
          </label>
          <label>
            Contact email (optional, admin only)
            <TakeoffInput
              type="email"
              maxLength={254}
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
            />
          </label>
          {errorMessage}
          <TakeoffButton type="submit" variant="cyan" disabled={busy}>
            {busy ? 'Saving…' : 'Save invoice'}
          </TakeoffButton>
        </form>
      </AccessibleModal>
      <AccessibleModal
        isOpen={!!deleting}
        onClose={() => {
          if (!busy) setDeleting(null);
        }}
        title="Delete sponsor invoice?"
      >
        <p>The link for {deleting?.name} will stop working. Its slug remains reserved.</p>
        {errorMessage}
        <TakeoffButton
          variant="danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api(`/admin/sponsors/${deleting!.id}`, 'DELETE');
              setDeleting(null);
              await load();
            })
          }
        >
          Confirm deletion
        </TakeoffButton>
      </AccessibleModal>
      <AccessibleModal
        isOpen={!!logs}
        onClose={() => setLogs(null)}
        title={`Access logs: ${logs?.name || ''}`}
      >
        <p>Most recent 500 visits. Location is approximate and may be unavailable.</p>
        {!logs?.rows.length ? (
          <p>No visits yet.</p>
        ) : (
          <div className="ticket-table-wrap">
            <table className="ticket-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Location</th>
                </tr>
              </thead>
              <tbody>
                {logs.rows.map((v, i) => (
                  <tr key={i}>
                    <td>{new Date(v.viewed_at).toLocaleString()}</td>
                    <td>{[v.city, v.country].filter(Boolean).join(', ') || 'Unknown'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AccessibleModal>
    </section>
  );
}
