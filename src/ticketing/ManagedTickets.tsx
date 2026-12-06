import { OrgMemberships } from './OrgMemberships';
import { ReceiptConfirmation, AdmissionCode } from './ReceiptConfirmation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { type Session } from '@supabase/supabase-js';
import { auth, ApiError } from './client';
import { EmailSignIn } from './EmailSignIn';
import {
  flow,
  HolderProfile,
  jst,
  failureText,
  fieldMessages,
  type Answers,
  type Forms,
  type ProfileData,
} from './EventProfile';

interface Managed {
  id: string;
  state: string;
  type: string;
  label: string;
  org: string;
  recipient: string;
  actions: string[];
  managed: boolean;
  held: boolean;
  order_id: string;
  expires_at: string | null;
  orgTypes: string[];
}
interface Dashboard {
  tickets: Managed[];
  now: string;
  deadline: string;
  closesAt: string;
  released: number;
}
interface InviteInfo {
  event: string;
  sender: string;
  type: string;
}
interface ClaimContext {
  type: string;
  orgTypes: string[];
  name?: string;
  prefill?: Answers;
  suggestedOrg?: string;
  holdsTicket: boolean;
}
interface BulkRow {
  row: number;
  email: string;
  ticket_type: string;
  name: string;
  suggested_org_name: string;
  error?: string;
}
interface BulkJob {
  remaining: Record<string, number>;
  id: string;
  rows: BulkRow[];
  completed: boolean;
}
const labels: Record<string, string> = {
  UNASSIGNED: 'Empty',
  INVITED: 'Invited',
  CLAIMED: 'Ready',
  CHECKED_IN: 'Checked in',
  VOID: 'Cancelled',
  self: 'Use for myself',
  reassign: 'Change person',
  revoke: 'Cancel invite',
  resend: 'Resend',
  assign: 'Assign',
  transfer: 'Transfer',
};

function download(header: string[], rows: Record<string, unknown>[], filename: string) {
  const field = (v: unknown) => {
    const s = String(v ?? '');
    return '"' + (/^[=+@\-\t\r]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  };
  const csv = [header.map(field), ...rows.map((r) => header.map((h) => field(r[h])))]
    .map((line) => line.join(','))
    .join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function BulkUpload({ orders, refresh }: { orders: string[]; refresh: () => Promise<void> }) {
  const [selectedOrder, setOrder] = useState(''),
    [job, setJob] = useState<BulkJob | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const order = orders.includes(selectedOrder) || job ? selectedOrder : orders[0];
  if (!orders.length && !job) return null;
  const columns = ['email', 'ticket_type', 'name', 'suggested_org_name'];
  async function upload(file: File) {
    setBusy(true);
    setOrder(order);
    setJob(null);
    setError('');
    try {
      const token = (await auth!.auth.getSession()).data.session?.access_token;
      const res = await fetch('/api/ticket-flow/bulk/preview', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'X-Order-Id': order,
          'Idempotency-Key': crypto.randomUUID(),
          'X-Takeoff-Environment': import.meta.env.VITE_APP_ENV || 'production',
        },
        body: file,
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error);
      setJob(result);
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!job) return;
    setBusy(true);
    try {
      setJob(await flow<BulkJob>('bulk/confirm', { job: job.id, requestKey: crypto.randomUUID() }));
      await refresh();
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Upload CSV</summary>
      <div className="ticket-form">
        <p>Up to 1,000 rows and 1 MB. Use UTF-8 or Shift_JIS.</p>
        <button onClick={() => download(columns, [], 'ticket-assignment-template.csv')}>
          Download CSV template
        </button>
        <label>
          Order
          <select
            disabled={busy || !orders.length}
            value={order}
            onChange={(e) => {
              setOrder(e.target.value);
              setJob(null);
            }}
          >
            {(job && !orders.includes(order) ? [order, ...orders] : orders).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </label>
        <input
          aria-label="Recipient CSV"
          type="file"
          accept=".csv,text/csv"
          disabled={busy || !orders.includes(order)}
          onChange={(e) => {
            if (e.target.files?.[0]) void upload(e.target.files[0]);
          }}
        />
        {error && <p role="alert">{error}</p>}
        {job && (
          <>
            <p>
              {job.rows.filter((r) => !r.error).length} {job.completed ? 'invited' : 'ready'} ·{' '}
              {job.rows.filter((r) => r.error).length} errors
            </p>
            <p>
              Empty tickets after import ·{' '}
              {Object.entries(job.remaining)
                .map(([type, count]) => type + ' ' + count)
                .join(' · ')}
            </p>
            <table>
              <thead>
                <tr>
                  {['Row', 'Email', 'Type', 'Name', 'Suggested organization', 'Result'].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {job.rows.map((r) => (
                  <tr key={r.row}>
                    <td>{r.row}</td>
                    <td>{r.email}</td>
                    <td>{r.ticket_type}</td>
                    <td>{r.name}</td>
                    <td>{r.suggested_org_name}</td>
                    <td>{r.error || 'OK'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {job.rows.some((r) => r.error) && (
              <button
                onClick={() =>
                  download(
                    [...columns, 'error'],
                    job.rows.filter((r) => r.error).map((r) => ({ ...r })),
                    'assignment-errors.csv',
                  )
                }
              >
                Download errors
              </button>
            )}
            {job.completed ? (
              <button
                onClick={() =>
                  download(
                    [...columns, 'error'],
                    job.rows.map((r) => ({ ...r })),
                    'assignment-results.csv',
                  )
                }
              >
                Download results
              </button>
            ) : (
              <button disabled={busy || !job.rows.some((r) => !r.error)} onClick={confirm}>
                Import valid rows
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function AccountContent({
  session,
  token,
  invitation,
  sender,
}: {
  sender?: string;
  session: Session;
  token: string;
  invitation: boolean;
}) {
  const [forms, setForms] = useState<Forms | null>(null),
    [dashboard, setDashboard] = useState<Dashboard | null>(null),
    [context, setContext] = useState<ClaimContext | null>(null);
  const [profile, setProfile] = useState<ProfileData>({
    name: '',
    answers: {},
    versions: {},
    consents: {},
  });
  const [selection, setSelection] = useState<{ ticket: Managed; action: string } | null>(null),
    [email, setEmail] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [typeFilter, setTypeFilter] = useState(''),
    [stateFilter, setStateFilter] = useState('');
  const request = useRef({ value: '', key: '' });
  const refresh = useCallback(async () => {
    setDashboard(await flow<Dashboard>('dashboard'));
  }, []);
  const refreshPaid = useCallback(() => {
    void refresh().catch((e) => setError(failureText(e)));
  }, [refresh]);
  const orderId = new URLSearchParams(location.search).get('order');
  useEffect(() => {
    let active = true;
    Promise.all([
      flow<Forms>('forms'),
      invitation ? flow<ClaimContext>('context', { token }) : Promise.resolve(null),
      invitation ? Promise.resolve(null) : flow<Dashboard>('dashboard'),
    ])
      .then(([f, c, d]) => {
        if (!active) return;
        setForms(f);
        setContext(c);
        setDashboard(d);
        setProfile({
          answers: { ...f.prefill, ...c?.prefill },
          name: c?.name || session.user.user_metadata?.name || '',
          versions: f.versions,
          consents: {},
        });
      })
      .catch((e) => {
        if (active)
          setError(
            e instanceof ApiError && e.details?.masked_email
              ? 'This ticket was sent to ' + e.details.masked_email
              : failureText(e),
          );
      });
    return () => {
      active = false;
    };
  }, [invitation, token, session.user.id, session.user.user_metadata?.name]);
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const action = invitation ? 'claim' : selection!.action;
      const data = invitation
        ? { token, ...profile }
        : {
            id: selection!.ticket.id,
            ...(action === 'self'
              ? profile
              : ['assign', 'transfer', 'reassign'].includes(action)
                ? { email }
                : {}),
          };
      const val = JSON.stringify([action, data]);
      if (val !== request.current.value) request.current = { value: val, key: crypto.randomUUID() };
      const result = await flow<{ id: string }>(action, {
        ...data,
        requestKey: request.current.key,
      });
      request.current = { value: '', key: '' };
      if (invitation || action === 'self') setDone(result.id);
      else {
        setSelection(null);
        setEmail('');
        await refresh();
      }
    } catch (e) {
      setFields(fieldMessages(e));
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  }
  const personal = selection?.action === 'self' || invitation;
  if (done)
    return (
      <>
        <h2>Your ticket is ready</h2>
        <AdmissionCode id={done} />
        <Link to={'/account/tickets/' + done}>View your admission QR</Link>
      </>
    );
  return (
    <>
      {error && (
        <p role="alert" className="ticket-field-errors">
          {error}
        </p>
      )}
      {!forms && !error && <p>Loading…</p>}
      {context?.holdsTicket ? (
        <p>You already have a ticket for {forms?.event}.</p>
      ) : (selection || context) && forms ? (
        <div className="ticket-form">
          <h2>{invitation ? 'Claim your ticket' : labels[selection!.action]}</h2>
          {personal ? (
            <HolderProfile
              errors={fields}
              forms={forms}
              type={context?.type || selection!.ticket.type}
              orgTypes={context?.orgTypes || selection!.ticket.orgTypes || []}
              value={profile}
              onChange={setProfile}
              sender={sender}
              buyerKeys={Object.keys(context?.prefill || {})}
              searchHint={context?.suggestedOrg}
            />
          ) : (
            ['assign', 'transfer', 'reassign'].includes(selection!.action) && (
              <label>
                Recipient email
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
            )
          )}
          <button disabled={busy} onClick={submit}>
            {invitation ? 'Claim ticket' : 'Confirm'}
          </button>
          {selection && (
            <button disabled={busy} onClick={() => setSelection(null)}>
              Back
            </button>
          )}
        </div>
      ) : null}
      {dashboard && !selection && (
        <>
          <h1>Manage tickets</h1>
          {orderId && <ReceiptConfirmation id={orderId} onPaid={refreshPaid} />}
          <Link to="/account/orders">Purchase receipts</Link>
          {forms && <OrgMemberships forms={forms} />}
          {dashboard.closesAt &&
            dashboard.deadline &&
            (new Date(dashboard.now) >= new Date(dashboard.closesAt) ? (
              <p>Assignment has closed.</p>
            ) : new Date(dashboard.now) >= new Date(dashboard.deadline) ? (
              <p>
                {dashboard.released || 0} unclaimed invites returned to you. Assign empty tickets by{' '}
                {jst(dashboard.closesAt)}.
              </p>
            ) : (
              Date.parse(dashboard.deadline) - Date.parse(dashboard.now) <= 7 * 86400000 && (
                <p>
                  {dashboard.tickets.filter((t) => t.managed && t.state === 'UNASSIGNED').length}{' '}
                  empty tickets and{' '}
                  {dashboard.tickets.filter((t) => t.managed && t.state === 'INVITED').length}{' '}
                  pending invites. Pending invitations return to you on {jst(dashboard.deadline)}.
                </p>
              )
            ))}
          <label>
            Type
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">All types</option>
              {Array.from(new Set(dashboard.tickets.map((t) => t.type))).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)}>
              <option value="">All statuses</option>
              {['UNASSIGNED', 'INVITED', 'CLAIMED', 'CHECKED_IN', 'VOID'].map((s) => (
                <option value={s} key={s}>
                  {labels[s]}
                </option>
              ))}
            </select>
          </label>
          {dashboard.tickets
            .filter(
              (t) =>
                (!typeFilter || t.type === typeFilter) && (!stateFilter || t.state === stateFilter),
            )
            .map((t) => (
              <article key={t.id}>
                <h3>
                  {t.label} · {labels[t.state]}
                </h3>
                <p>{[t.recipient, t.org].filter(Boolean).join(' · ')}</p>
                {t.expires_at && <p>Expires {jst(t.expires_at)}</p>}
                <div className="ticket-actions">
                  {t.held && <Link to={'/account/tickets/' + t.id}>Admission QR</Link>}
                  {t.actions.map((a) => (
                    <button
                      key={a}
                      onClick={() => {
                        setSelection({ ticket: t, action: a });
                        setEmail('');
                        setError('');
                      }}
                    >
                      {labels[a]}
                    </button>
                  ))}
                </div>
              </article>
            ))}
          {!dashboard.tickets.length && <p>No tickets to manage yet.</p>}
          <BulkUpload
            orders={Array.from(
              new Set(
                dashboard.tickets
                  .filter((t) => t.managed && t.actions.includes('assign'))
                  .map((t) => t.order_id),
              ),
            )}
            refresh={refresh}
          />
        </>
      )}
    </>
  );
}
export function ManagedTickets({ invitation = false }: { invitation?: boolean }) {
  const [token] = useState(() => location.hash.slice(1)),
    [session, setSession] = useState<Session | null>(null),
    [ready, setReady] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const [info, setInfo] = useState<InviteInfo | null>(null),
    [error, setError] = useState(''),
    [decline, setDecline] = useState(new URLSearchParams(location.search).has('decline')),
    [declined, setDeclined] = useState(false);
  useEffect(() => {
    if (!auth) return;
    const { data } = auth.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      if (s) setSwitchError('');
      setReady(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    let active = true;
    if (invitation)
      flow<InviteInfo>('open', { token })
        .then((v) => {
          if (active) setInfo(v);
        })
        .catch(() => {
          if (active) setError('This link is no longer valid. Contact the person who sent it.');
        });
    return () => {
      active = false;
    };
  }, [invitation, token]);
  return (
    <main className="ticket-panel ticket-form">
      {error ? (
        <p role="alert">{error}</p>
      ) : declined ? (
        <p>Invitation declined.</p>
      ) : invitation && !info ? (
        <p>Opening invitation…</p>
      ) : (
        <>
          {info && (
            <>
              <h1>{info.event}</h1>
              <p>
                {info.sender} sent you a {info.type} ticket.
              </p>
            </>
          )}
          {invitation && session && (
            <button
              onClick={async () => {
                setSwitchError('');
                try {
                  const { error } = await auth!.auth.signOut({ scope: 'local' });
                  if (error) throw error;
                } catch (e) {
                  setSwitchError(failureText(e));
                }
              }}
            >
              Switch account
            </button>
          )}
          {switchError && (
            <p role="alert">
              {!session && 'Signed out on this device. '}
              {switchError}
            </p>
          )}
          {!auth ? (
            <p>Ticketing unavailable.</p>
          ) : !ready ? (
            <p>Loading sign-in…</p>
          ) : !session ? (
            <EmailSignIn
              client={auth}
              purpose={invitation ? 'invite' : 'managed'}
              transferToken={token}
            />
          ) : (
            <AccountContent
              key={session.user.id}
              sender={info?.sender}
              session={session}
              token={token}
              invitation={invitation}
            />
          )}
          {info &&
            (decline ? (
              <div>
                <p>Decline this invitation?</p>
                <button
                  onClick={() =>
                    flow('decline', { token, confirmed: true })
                      .then(() => setDeclined(true))
                      .catch((e) => setError(failureText(e)))
                  }
                >
                  Confirm decline
                </button>
                <button onClick={() => setDecline(false)}>Keep invitation</button>
              </div>
            ) : (
              <button onClick={() => setDecline(true)}>This isn’t for me</button>
            ))}
        </>
      )}
    </main>
  );
}
