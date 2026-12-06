import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './client';
import { flow, failureText, jst } from './EventProfile';

interface Receipt {
  status: string;
  draftVersion: string;
  total: number;
  expiresAt: string;
  ownTicket: string | null;
  confirmation?: { sent: string[]; empty: number; conflicts: { email: string; ticket: string }[] };
}
export function AdmissionCode({ id }: { id: string }) {
  const [image, setImage] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    Promise.all([api<{ credential: string }>('/tickets/' + id + '/qr'), import('qrcode')])
      .then(async ([r, qr]) => {
        const data = await qr.toDataURL(r.credential, { width: 320, margin: 3 });
        if (active) setImage(data);
      })
      .catch((e) => {
        if (active) setError(failureText(e));
      });
    return () => {
      active = false;
    };
  }, [id]);
  return image ? (
    <div>
      <img src={image} width="240" height="240" alt="Your conference admission QR code" />
      <a href={image} download="takeoff-ticket.png">
        Save admission QR
      </a>
    </div>
  ) : (
    <p role={error ? 'alert' : 'status'}>{error || 'Loading admission QR…'}</p>
  );
}
export function ReceiptConfirmation({ id, onPaid }: { id: string; onPaid: () => void }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await flow<Receipt>('receipt', { id });
        if (!active) return;
        setReceipt(result);
        if (['pending', 'confirming'].includes(result.status)) timer = setTimeout(read, 2500);
        else if (result.status === 'paid') onPaid();
      } catch (e) {
        if (active) setError(failureText(e));
      }
    }
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, onPaid]);
  if (error) return <p role="alert">{error}</p>;
  if (
    receipt?.status === 'pending' &&
    new URLSearchParams(location.search).get('payment') === 'canceled'
  ) {
    return (
      <section>
        <h2>Resume payment</h2>
        <p>
          Your reserved order totals ¥{receipt.total.toLocaleString()}. The reservation expires at{' '}
          {jst(receipt.expiresAt)}.
        </p>
        <button
          onClick={() =>
            flow<{ url: string }>('payment', { id, draftVersion: receipt.draftVersion })
              .then((r) => location.assign(r.url))
              .catch((e) => setError(failureText(e)))
          }
        >
          Return to secure payment
        </button>
      </section>
    );
  }
  if (!receipt || ['pending', 'confirming'].includes(receipt.status))
    return <p role="status">Awaiting payment confirmation.</p>;
  if (receipt.status === 'needs_review')
    return (
      <p role="status">
        Payment received. No tickets were issued. Staff are reviewing the payment for an external
        refund.
      </p>
    );
  if (receipt.status !== 'paid')
    return (
      <p>
        This payment attempt ended. <Link to="/">Return to registration</Link>
      </p>
    );
  return (
    <section>
      <h2>Purchase confirmed</h2>
      {receipt.ownTicket && <AdmissionCode id={receipt.ownTicket} />}
      {receipt.confirmation && (
        <>
          <p>{receipt.confirmation.empty} empty tickets to assign below.</p>
          {receipt.confirmation.sent.map((address) => (
            <p key={address}>Invitation sent to {address}</p>
          ))}
          {receipt.confirmation.conflicts.map((c) => (
            <p key={c.ticket}>
              Ticket {c.ticket.slice(0, 8)} is empty because {c.email} became unavailable.
            </p>
          ))}
        </>
      )}
    </section>
  );
}
