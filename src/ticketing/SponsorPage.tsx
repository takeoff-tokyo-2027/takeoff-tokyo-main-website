import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { TakeoffBadge, TakeoffButton, TakeoffCard, TakeoffInput } from '@takeoff-tokyo/ui';
import { api, ApiError, money } from './client';
import type { Sponsor } from './SponsorInvoices';
import logo from '@takeoff-tokyo/ui/assets/takeoff_tokyo.svg';
import '../styles/sponsors.css';

type PublicInvoice = Sponsor & { attempt_status: string | null };

function awaitingPayment(invoice: PublicInvoice) {
  return (
    (invoice.status === 'pending' || invoice.status === 'processing') &&
    (invoice.attempt_status === 'pending' ||
      invoice.attempt_status === 'processing' ||
      (invoice.status === 'processing' && invoice.attempt_status == null))
  );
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
    const load = () =>
      api<PublicInvoice>(`/sponsors/${encodeURIComponent(slug)}${query}`)
        .then((result) => {
          if (canceled) return;
          setSponsor(result);
          if (returned && awaitingPayment(result)) timer = setTimeout(load, 5000);
        })
        .catch((e) => {
          if (!canceled) {
            setError(e.message);
            setMissing(e instanceof ApiError && e.status === 404);
          }
        });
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
      const result = await api<{ url: string }>(`/sponsors/${slug}/checkout`, 'POST', {
        name: data.get('name'),
        email: data.get('email'),
      });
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
          {paid ? (
            <footer className="sponsor-invoice-footer">
              <TakeoffBadge
                variant="success"
                icon={<span aria-hidden="true">✓</span>}
                role="status"
              >
                Paid
              </TakeoffBadge>
            </footer>
          ) : sponsor.status !== 'pending' ? (
            <p role="status">
              {sponsor.status === 'processing'
                ? 'Payment is processing. Confirmation will appear after verification.'
                : sponsor.status === 'refunded'
                  ? 'This sponsorship payment has been refunded.'
                  : 'This payment needs review. Please contact the Takeoff Tokyo team.'}
            </p>
          ) : returned && awaitingPayment(sponsor) ? (
            <p role="status">
              Waiting for verified payment confirmation. This page updates automatically.
            </p>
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
