import { useEffect, useRef, useState } from 'react';
import { TakeoffBadge, TakeoffButton, TakeoffCard, TakeoffInput } from '@takeoff-tokyo/ui';
import { AccessibleModal } from './AccessibleModal';
import { api, money, toMinor, fromMinor } from './client';
import { paymentStatusLabel } from './display';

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
  checkout_expires_at?: string | null;
}
interface View {
  viewed_at: string;
  city: string;
  country: string;
}
const MAX_PERKS = 30;
const perkRow = (value = '') => ({ id: crypto.randomUUID(), value });
const link = (slug: string) => `${window.location.origin}/thanks-${slug}`;

function suggestSlug(name: string, requestKey: string) {
  if (!name.trim()) return '';
  const normalized = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 80)
    .replace(/-$/, '');
  return normalized || `sponsor-${requestKey.slice(0, 8)}`;
}

function checkoutLockMessage(invoice: Invoice, now: number) {
  if (!invoice.checkout_locked) return null;
  const expiresAt = Date.parse(invoice.checkout_expires_at ?? '');
  if (!Number.isFinite(expiresAt)) return 'Checkout in Progress. Refresh for updates.';

  const seconds = Math.ceil((expiresAt - now) / 1000);
  if (seconds <= 0) return 'Checkout timer ended. Refresh for invoice status.';

  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  const remainder = String(seconds % 60).padStart(2, '0');
  return `Checkout in Progress. Refresh or retry operations in ${minutes}:${remainder}`;
}

export function SponsorInvoices() {
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [now, setNow] = useState(Date.now);
  const [editing, setEditing] = useState<Invoice | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<Invoice | null>(null);
  const [logs, setLogs] = useState<{ name: string; rows: View[] } | null>(null);
  const [name, setName] = useState('');
  const [customSlug, setCustomSlug] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('JPY');
  const [perkRows, setPerkRows] = useState<ReturnType<typeof perkRow>[]>([]);
  const nextPerkFocus = useRef<string | null>(null);
  const [contactEmail, setContactEmail] = useState('');
  const [requestKey, setRequestKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const slug = customSlug ?? suggestSlug(name, requestKey);
  async function load() {
    const data = await api<{ sponsors: Invoice[] }>('/admin/sponsors');
    setNow(Date.now());
    setInvoices(data.sponsors);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  const lastCheckoutExpiry = (invoices ?? []).reduce(
    (latest, invoice) => Math.max(latest, Date.parse(invoice.checkout_expires_at ?? '') || 0),
    0,
  );
  useEffect(() => {
    if (lastCheckoutExpiry <= Date.now()) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= lastCheckoutExpiry) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lastCheckoutExpiry]);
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
    setCustomSlug(invoice?.slug ?? null);
    setCurrency(invoice?.currency || 'JPY');
    setAmount(invoice ? fromMinor(invoice.amount, invoice.currency) : '');
    setPerkRows((invoice?.perks.length ? invoice.perks : ['']).map(perkRow));
    setContactEmail(invoice?.contact_email || '');
    setRequestKey(invoice?.request_key || crypto.randomUUID());
    setError('');
    setOpen(true);
  }
  function addPerk(after: number) {
    if (perkRows.length >= MAX_PERKS) return;
    const row = perkRow();
    nextPerkFocus.current = row.id;
    setPerkRows((current) => [...current.slice(0, after + 1), row, ...current.slice(after + 1)]);
  }
  function removePerk(index: number) {
    const remaining = perkRows.filter((_, i) => i !== index);
    if (!remaining.length) remaining.push(perkRow());
    nextPerkFocus.current = remaining[Math.min(index, remaining.length - 1)].id;
    setPerkRows(remaining);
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
                  {paymentStatusLabel(invoice.status)}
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
              {invoice.checkout_locked && <p>{checkoutLockMessage(invoice, now)}</p>}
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
                  perks: perkRows.map(({ value }) => value.trim()).filter(Boolean),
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
              placeholder="demo-sponsor"
              readOnly={editing !== null}
              value={slug}
              onChange={(e) => setCustomSlug(e.target.value)}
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
          <fieldset className="sponsor-perks" aria-describedby="sponsor-perk-hint" disabled={busy}>
            <legend>Package perks (up to {MAX_PERKS})</legend>
            <p id="sponsor-perk-hint">Press Enter or Return to add another perk.</p>
            {perkRows.map((row, index) => (
              <div className="sponsor-perk-row" key={row.id}>
                <TakeoffInput
                  aria-label={`Perk ${index + 1}`}
                  enterKeyHint="enter"
                  maxLength={300}
                  value={row.value}
                  ref={(input) => {
                    if (input && nextPerkFocus.current === row.id) {
                      input.focus();
                      nextPerkFocus.current = null;
                    }
                  }}
                  onChange={(e) => {
                    const value = e.target.value;
                    setPerkRows((current) =>
                      current.map((perk) => (perk.id === row.id ? { ...perk, value } : perk)),
                    );
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (!e.repeat) addPerk(index);
                  }}
                />
                <TakeoffButton
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove perk ${index + 1}`}
                  disabled={perkRows.length === 1 && !row.value}
                  onClick={() => removePerk(index)}
                >
                  ×
                </TakeoffButton>
              </div>
            ))}
          </fieldset>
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
              await api(`/admin/sponsors/${deleting!.id}`, 'DELETE', {
                version: deleting!.version,
              });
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
