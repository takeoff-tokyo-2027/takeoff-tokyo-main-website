import { reservationClock } from './clock';
import { Questions } from './EventProfile';
import { useEffect, useRef, useState } from 'react';
import { auth, type Catalog, money } from './client';
import type { Session } from '@supabase/supabase-js';
import { EmailSignIn } from './EmailSignIn';
import {
  failureText,
  fieldMessages,
  flow,
  HolderProfile,
  jst,
  type Forms,
  type ProfileData,
} from './EventProfile';

type Line = Catalog['types'][number];
type Recipient = {
  prefill?: Record<string, string | number | boolean | string[] | null>;
  type: string;
  email: string;
  name: string;
  suggested_org_name?: string;
};
type AttendanceProps = {
  attending: boolean | null;
  onChange: (value: boolean) => void;
  holdsTicket?: boolean;
};
function Attendance({ attending, onChange, holdsTicket }: AttendanceProps) {
  return (
    <fieldset>
      <legend>Are you attending?</legend>
      <label>
        <input
          name="attendance"
          type="radio"
          checked={attending === true}
          disabled={holdsTicket}
          onChange={() => onChange(true)}
        />{' '}
        Yes, one ticket is for me
      </label>
      {holdsTicket && <p>You already have a ticket for this event.</p>}
      <label>
        <input
          name="attendance"
          type="radio"
          checked={attending === false}
          onChange={() => onChange(false)}
        />{' '}
        No, I’m buying for others
      </label>
    </fieldset>
  );
}

export function ReservedCheckout({
  catalog,
  session,
  ready,
  initialType,
}: {
  catalog: Catalog;
  session: Session | null;
  ready: boolean;
  initialType?: string;
}) {
  const [qty, setQty] = useState<Record<string, number>>(() =>
    initialType ? { [initialType]: 1 } : {},
  );
  const [discount, setDiscount] = useState('');
  const [selecting, setSelecting] = useState(true);
  const [choice, setChoice] = useState<boolean | null>(null);
  const selected = catalog.types.filter((t) => qty[t.code] > 0);
  const count = selected.reduce((sum, t) => sum + qty[t.code], 0);
  if (selecting || count === 0)
    return (
      <section className="ticket-form">
        <h2>Select tickets</h2>
        {catalog.types.map((t) => (
          <label key={t.code}>
            {t.label} · {money(t.amount, t.currency)}
            {t.remaining != null && ' · ' + t.remaining + ' available'}
            <input
              aria-label={t.label + ' quantity'}
              type="number"
              min="0"
              max="50"
              value={qty[t.code] || 0}
              onChange={(e) =>
                setQty({
                  ...qty,
                  [t.code]: Math.max(0, Math.min(50, Math.trunc(Number(e.target.value) || 0))),
                })
              }
            />
          </label>
        ))}
        <label>
          Discount code (optional)
          <input value={discount} onChange={(e) => setDiscount(e.target.value)} />
        </label>

        <button disabled={count < 1 || count > 50} onClick={() => setSelecting(false)}>
          Continue
        </button>
      </section>
    );
  if (!ready || !session)
    return (
      <section className="ticket-form">
        <Attendance attending={choice} onChange={setChoice} />
        {choice !== null &&
          (ready && auth ? (
            <>
              <p>Verify your email to reserve these tickets.</p>
              <EmailSignIn client={auth} purpose="checkout" />
            </>
          ) : (
            <p role="status">{ready ? 'Ticketing unavailable.' : 'Loading sign-in…'}</p>
          ))}
        <button onClick={() => setSelecting(true)}>Edit ticket selection</button>
      </section>
    );
  return (
    <BuyerCheckout
      key={session.user.id}
      email={session.user.email || ''}
      selected={selected}
      count={count}
      qty={qty}
      discount={discount}
      choice={choice}
      onChoice={setChoice}
      onSelect={() => setSelecting(true)}
    />
  );
}

function BuyerCheckout({
  email,
  selected,
  count,
  qty,
  discount,
  choice,
  onChoice,
  onSelect,
}: {
  email: string;
  selected: Line[];
  count: number;
  qty: Record<string, number>;
  discount: string;
  choice: boolean | null;
  onChoice: (choice: boolean) => void;
  onSelect: () => void;
}) {
  const [forms, setForms] = useState<Forms | null>(null);
  const attending = forms?.holdsTicket ? false : choice;
  const [buyerName, setBuyerName] = useState('');
  const [step, setStep] = useState<'attendance' | 'details' | 'review'>('attendance'),
    [own, setOwn] = useState(''),
    [rows, setRows] = useState<Record<string, Recipient>>({});
  const [profile, setProfile] = useState<ProfileData>({
    name: '',
    answers: {},
    consents: {},
    versions: {},
  });
  const [hold, setHold] = useState<{ id: string; expiresAt: string; total: number } | null>(null),
    [extended, setExtended] = useState(false),
    [version, setVersion] = useState('');
  const clock = useRef(reservationClock());
  const [now, setNow] = useState(clock.current.now),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [billing, setBilling] = useState({ name: '', address: '', tax_id: '' });
  const request = useRef<{ payload: string; key: string } | null>(null);
  const keyFor = (data: unknown) => {
    const payload = JSON.stringify(data);
    if (request.current?.payload !== payload)
      request.current = { payload, key: crypto.randomUUID() };
    return request.current.key;
  };
  useEffect(() => {
    let active = true;
    flow<Forms>('forms')
      .then((f) => {
        if (active) {
          setForms(f);
          setProfile((p) => ({ ...p, versions: f.versions, answers: f.prefill }));
        }
      })
      .catch((e) => {
        if (active) setError(failureText(e));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!hold) return;
    const timer = setInterval(() => setNow(clock.current.now()), 1000);
    return () => clearInterval(timer);
  }, [hold]);
  const ownType = selected.find((t) => t.code === own) || selected[0];
  const slots = (t: Line) =>
    Array.from(
      { length: Math.max(0, qty[t.code] - (attending && t === ownType ? 1 : 0)) },
      (_, i) => t.code + ':' + i,
    );
  const assignments = selected.flatMap((t) =>
    slots(t)
      .map((k) => rows[k])
      .filter((r) => r?.email.trim()),
  );
  const remaining = hold ? Math.max(0, Math.ceil((Date.parse(hold.expiresAt) - now) / 1000)) : 0;
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setFields({});
    try {
      await fn();
    } catch (e) {
      const messages = fieldMessages(e);
      setFields(messages);
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  }
  async function reserve() {
    const data = {
      qty: Object.fromEntries(selected.map((t) => [t.code, qty[t.code]])),
      name: buyerName,
      discountCode: discount,
    };
    const next = await flow<{ id: string; expiresAt: string; total: number; now: string }>(
      'reserve',
      {
        ...data,
        requestKey: keyFor(data),
      },
    );
    clock.current = reservationClock(Date.parse(next.now));
    setHold(next);
    setExtended(false);
    setVersion('');
    setNow(clock.current.now());
    setStep('details');
    request.current = null;
  }
  async function submit() {
    const draft = {
      attending,
      assignments,
      billing,
      ...(attending ? { ...profile, own_type: ownType.code } : {}),
    };
    const data = { id: hold!.id, draft };
    const saved = await flow<{ draftVersion: string; orgId?: string }>('submit', {
      ...data,
      requestKey: keyFor(data),
    });
    if (saved.orgId)
      setProfile((p) => ({
        ...p,
        org: { mode: 'EXISTING', id: saved.orgId },
        org_answers: undefined,
      }));
    setVersion(saved.draftVersion);
    setStep('review');
  }
  async function edit() {
    await flow('edit', { id: hold!.id, requestKey: keyFor({ edit: version }) });
    setVersion('');
    setStep('details');
  }
  return (
    <section className="ticket-form">
      <h2>
        {step === 'review'
          ? 'Review and pay'
          : step === 'details'
            ? 'Ticket details'
            : 'Attendance'}
      </h2>
      {error && (
        <p role="alert" className="ticket-field-errors">
          {error}
        </p>
      )}
      {!forms ? (
        <p>Loading checkout…</p>
      ) : hold && remaining === 0 ? (
        <div role="alert">
          <h3>Your reserved tickets were released</h3>
          <button
            onClick={() => {
              setHold(null);
              setStep('attendance');
              request.current = null;
            }}
          >
            Start again
          </button>
        </div>
      ) : (
        <>
          {hold && (
            <p role="timer">
              Reserved for {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}{' '}
              {remaining <= 120 && !extended && (
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const res = await flow<{ expiresAt: string }>('extend', {
                        id: hold.id,
                        requestKey: keyFor({ extend: hold.id }),
                      });
                      setHold({ ...hold, ...res });
                      setExtended(true);
                    })
                  }
                >
                  Need more time?
                </button>
              )}
            </p>
          )}
          {step === 'attendance' && (
            <>
              <Attendance
                attending={attending}
                onChange={onChoice}
                holdsTicket={forms.holdsTicket}
              />
              <p>Buying as {email}</p>
              <label>
                Buyer name
                <input
                  disabled={busy || !!hold}
                  autoComplete="name"
                  value={buyerName}
                  onChange={(e) => {
                    const name = e.target.value;
                    setBuyerName(name);
                    if (!profile.name || profile.name === buyerName)
                      setProfile({ ...profile, name });
                  }}
                />
              </label>
              <button
                disabled={busy}
                onClick={async () => {
                  if (hold)
                    await run(async () => {
                      await flow('cancel', {
                        id: hold.id,
                        requestKey: keyFor({ cancel: hold.id }),
                      });
                      onSelect();
                    });
                  else onSelect();
                }}
              >
                Edit ticket selection
              </button>
              <button
                disabled={busy || attending === null || !buyerName.trim()}
                onClick={() => (hold ? setStep('details') : run(reserve))}
              >
                {hold ? 'Continue' : 'Reserve tickets'}
              </button>
            </>
          )}
          {step === 'details' && (
            <fieldset
              className="ticket-form"
              disabled={busy}
              aria-label="Ticket questionnaires and assignments"
            >
              {attending && (
                <>
                  <h3>Your {ownType.label} ticket</h3>
                  {selected.length > 1 && (
                    <label>
                      Your ticket type
                      <select
                        value={ownType.code}
                        onChange={(e) => {
                          setOwn(e.target.value);
                          setProfile({ ...profile, org: undefined, org_answers: undefined });
                        }}
                      >
                        {selected.map((t) => (
                          <option key={t.code} value={t.code}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <HolderProfile
                    errors={fields}
                    forms={forms}
                    type={ownType.code}
                    orgTypes={ownType.orgTypes || []}
                    value={profile}
                    onChange={setProfile}
                  />
                </>
              )}
              {count > Number(attending) && (
                <>
                  <h3>Tickets for others</h3>
                  <p>
                    Enter an email to send an invitation after payment, or leave it blank to assign
                    later. Each recipient must complete their questionnaire to claim their ticket.
                  </p>
                </>
              )}
              {selected
                .filter((t) => slots(t).length > 0)
                .map((t) => (
                  <fieldset key={t.code}>
                    <legend>
                      {t.label} — {slots(t).length} tickets
                    </legend>
                    {slots(t).map((k, i) => {
                      const row = rows[k] || { type: t.code, email: '', name: '' };
                      return (
                        <div key={k}>
                          <label>
                            Recipient {i + 1} email
                            <input
                              type="email"
                              value={row.email}
                              onChange={(e) =>
                                setRows({ ...rows, [k]: { ...row, email: e.target.value } })
                              }
                            />
                          </label>
                          {fields['assignments[' + assignments.indexOf(row) + '].email'] && (
                            <small role="alert">
                              {fields['assignments[' + assignments.indexOf(row) + '].email']}
                            </small>
                          )}
                          {row.email &&
                            assignments.findIndex(
                              (a) =>
                                a.email.trim().toLowerCase() === row.email.trim().toLowerCase(),
                            ) < assignments.indexOf(row) && (
                              <small role="alert">This email already appears in the order.</small>
                            )}
                          {row.email && (
                            <>
                              <label>
                                Name (optional)
                                <input
                                  value={row.name}
                                  onChange={(e) =>
                                    setRows({ ...rows, [k]: { ...row, name: e.target.value } })
                                  }
                                />
                              </label>
                              <label>
                                Suggested organization
                                <input
                                  value={row.suggested_org_name || ''}
                                  onChange={(e) =>
                                    setRows({
                                      ...rows,
                                      [k]: { ...row, suggested_org_name: e.target.value },
                                    })
                                  }
                                />
                              </label>
                              <details>
                                <summary>Prefill questionnaire answers (optional)</summary>
                                <Questions
                                  questions={forms.forms.PERSON_COMMON}
                                  type={t.code}
                                  forms={forms}
                                  answers={row.prefill || {}}
                                  change={(prefill) =>
                                    setRows({ ...rows, [k]: { ...row, prefill } })
                                  }
                                />
                              </details>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </fieldset>
                ))}
              <details>
                <summary>Billing details (optional)</summary>
                {(['name', 'address', 'tax_id'] as const).map((k) => (
                  <label key={k}>
                    {k.replace('_', ' ')}
                    <input
                      value={billing[k]}
                      onChange={(e) => setBilling({ ...billing, [k]: e.target.value })}
                    />
                  </label>
                ))}
              </details>
              {assignments.length > 0 && (
                <button disabled={busy} onClick={() => setRows({})}>
                  Leave all empty
                </button>
              )}
              <button disabled={busy} onClick={() => setStep('attendance')}>
                Back
              </button>
              <button disabled={busy} onClick={() => run(submit)}>
                Review order
              </button>
            </fieldset>
          )}
          {step === 'review' && hold && (
            <>
              {selected.map((t) => (
                <p key={t.code}>
                  {t.label} × {qty[t.code]} · {money(t.amount * qty[t.code])}
                </p>
              ))}
              <strong>Total {money(hold.total)}</strong>
              <p>
                {attending ? 1 : 0} for you · {assignments.length}{' '}
                {assignments.length === 1 ? 'invitation' : 'invitations'} ·{' '}
                {count - Number(attending) - assignments.length} empty
              </p>
              <p>
                Pending invites return to you on {jst(forms.deadline)}. You can assign empty tickets
                until {jst(forms.closesAt)}. Once an invite is sent, contact support to change it.
              </p>
              <button disabled={busy} onClick={() => run(edit)}>
                Back
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const result = await flow<{ url: string }>('payment', {
                      id: hold.id,
                      draftVersion: version,
                    });
                    window.location.assign(result.url);
                  })
                }
              >
                {hold.total ? 'Pay' : 'Confirm tickets'}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
