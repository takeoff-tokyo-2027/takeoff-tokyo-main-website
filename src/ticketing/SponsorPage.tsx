import type { z } from 'zod';
import type * as contract from '../../contracts/http.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { TakeoffBadge, TakeoffButton, TakeoffCard, TakeoffInput } from '@takeoff-tokyo/ui';
import { api, ApiError, money } from './client';
import logo from '@takeoff-tokyo/ui/assets/takeoff_tokyo.svg';
import '../styles/sponsors.css';

type PublicInvoice = z.output<typeof contract.PublicInvoice>;

function awaitingPayment(invoice: PublicInvoice) {
  if (invoice.status !== 'pending' && invoice.status !== 'processing') return false;
  // Older Workers omitted the attempt status. A newer Worker returns null if no attempt matches.
  return (
    invoice.attempt_status === undefined ||
    invoice.attempt_status === 'pending' ||
    invoice.attempt_status === 'processing' ||
    (invoice.status === 'processing' && invoice.attempt_status === null)
  );
}

function InvoicePaymentStatus({ status }: { status: PublicInvoice['status'] }) {
  switch (status) {
    case 'paid':
      return (
        <footer className="sponsor-invoice-footer">
          <TakeoffBadge variant="success" icon={<span aria-hidden="true">✓</span>} role="status">
            Paid
          </TakeoffBadge>
        </footer>
      );
    case 'processing':
      return (
        <p role="status">Payment is processing. Confirmation will appear after verification.</p>
      );
    default:
      return <p role="status">This payment needs review. Please contact the Takeoff Tokyo team.</p>;
  }
}

export function SponsorPage() {
  const { pathname, search } = useLocation();
  const slug = pathname.replace(/^\/thanks-/, '').replace(/\/$/, '');
  const [sponsor, setSponsor] = useState<PublicInvoice | null>(null);
  const params = new URLSearchParams(search);
  const returned = params.get('payment') === 'processing';
  const attempt = returned ? params.get('attempt') : null;
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pollingPaused, setPollingPaused] = useState(false);
  const tracked = useRef('');
  useEffect(() => {
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    setSponsor(null);
    setError('');
    setMissing(false);
    const query = attempt
      ? `?attempt=${encodeURIComponent(attempt)}`
      : returned
        ? '?payment=processing'
        : '';
    setPollingPaused(false);
    let attempts = 0;
    async function load() {
      try {
        const result = await api<PublicInvoice>(`/sponsors/${encodeURIComponent(slug)}${query}`);
        if (canceled) return;
        setSponsor(result);
        if (returned && awaitingPayment(result)) {
          if (++attempts < 24) timer = setTimeout(load, 5000);
          else setPollingPaused(true);
        }
      } catch (e) {
        if (canceled) return;
        setError((e as Error).message);
        setMissing(e instanceof ApiError && e.status === 404);
      }
    }
    void load();
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [slug, returned, attempt, revision]);
  useEffect(() => {
    if (!sponsor || tracked.current === slug) return;
    tracked.current = slug;
    void api(`/sponsors/${encodeURIComponent(slug)}/views`, 'POST', {}).catch(() => {});
  }, [sponsor, slug]);
  async function checkout(form: HTMLFormElement) {
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      const result = await api<z.output<typeof contract.CheckoutLink>>(
        `/sponsors/${slug}/checkout`,
        'POST',
        {
          name: String(data.get('name') ?? ''),
          email: String(data.get('email') ?? ''),
        } satisfies z.input<typeof contract.SponsorCheckout>,
      );
      window.location.assign(result.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const paid = sponsor?.status === 'paid';
  return (
    <main className="site-container sponsor-page">
      <header className="sponsor-masthead">
        <Link to="/" aria-label="Takeoff Tokyo home">
          <img className="panel-logo" src={logo} height={30} alt="Takeoff Tokyo" />
        </Link>
        <p>March 17–18, 2027 · Tokyo</p>
      </header>
      {missing ? (
        <h1>Sponsorship link not found</h1>
      ) : !sponsor ? (
        <h1>{error ? 'Unable to load sponsorship' : 'Loading sponsorship…'}</h1>
      ) : (
        <TakeoffCard className="sponsor-invoice">
          <header className="sponsor-invoice-heading">
            <h1>Sponsorship invoice</h1>
            <dl className="sponsor-invoice-recipient">
              <dt>Bill to</dt>
              <dd>{sponsor.name}</dd>
            </dl>
          </header>
          <dl className={`sponsor-invoice-total${paid ? ' sponsor-invoice-total--paid' : ''}`}>
            <dt>{sponsor.status === 'pending' ? 'Amount due' : 'Invoice total'}</dt>
            <dd>
              <strong>{money(sponsor.amount, sponsor.currency)}</strong>
              <span>{sponsor.currency}</span>
            </dd>
          </dl>
          {sponsor.perks.length > 0 && (
            <section className="sponsor-invoice-details" aria-labelledby="sponsor-package-details">
              <h2 id="sponsor-package-details">Package details</h2>
              <ul role="list">
                {sponsor.perks.map((perk, i) => (
                  <li key={i}>{perk}</li>
                ))}
              </ul>
            </section>
          )}
          {returned &&
            (sponsor.attempt_status === 'failed' || sponsor.attempt_status === 'expired') && (
              <p role="status">
                {sponsor.attempt_status === 'failed' ? 'Payment failed.' : 'Checkout expired.'}
                {sponsor.status === 'pending' && ' You can try again below.'}
              </p>
            )}
          {sponsor.status !== 'pending' ? (
            <InvoicePaymentStatus status={sponsor.status} />
          ) : returned && awaitingPayment(sponsor) ? (
            !pollingPaused &&
            !error && (
              <p role="status">
                Waiting for verified payment confirmation. This page updates automatically.
              </p>
            )
          ) : (
            <>
              {params.has('canceled') && <p>Payment was canceled. You can resume below.</p>}
              <form
                className="ticket-form sponsor-payment-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void checkout(e.currentTarget);
                }}
              >
                <label>
                  Contact name
                  <TakeoffInput name="name" autoComplete="name" required maxLength={200} />
                </label>
                <label>
                  Receipt email
                  <TakeoffInput
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                  />
                </label>
                <TakeoffButton variant="cyan" type="submit" disabled={busy}>
                  {busy ? 'Preparing checkout…' : 'Continue to secure payment'}
                </TakeoffButton>
              </form>
            </>
          )}
        </TakeoffCard>
      )}
      {pollingPaused && (
        <div role="status">
          <p>Payment confirmation is still pending.</p>
          <TakeoffButton variant="secondary" onClick={() => setRevision((v) => v + 1)}>
            Check payment status
          </TakeoffButton>
        </div>
      )}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <TakeoffButton variant="secondary" onClick={() => setRevision((v) => v + 1)}>
            Retry
          </TakeoffButton>
        </div>
      )}
      <Link to="/">Back to Takeoff Tokyo</Link>
    </main>
  );
}
