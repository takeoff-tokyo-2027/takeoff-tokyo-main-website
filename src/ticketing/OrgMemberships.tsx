import { useRef, useState } from 'react';
import { flow, failureText, type Forms, type Answers, Questions } from './EventProfile';
interface Membership {
  id: string;
  name: string;
  role: string;
  kind: string;
  complete: boolean;
}
interface Detail {
  members: { id: string; email: string; role: string; active: boolean }[];
  profile: Answers | null;
}
export function OrgMemberships({ forms }: { forms: Forms }) {
  const [list, setList] = useState<Membership[] | null>(null),
    [org, setOrg] = useState<Membership | null>(null),
    [detail, setDetail] = useState<Detail | null>(null);
  const [answers, setAnswers] = useState<Answers>({}),
    [editing, setEditing] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const selection = useRef(0);
  async function show(o: Membership) {
    const current = ++selection.current;
    setDetail(null);
    setError('');
    setOrg(o);
    setEditing(false);
    try {
      const response = await flow<Detail>('members', { id: o.id });
      if (current === selection.current) setDetail(response);
    } catch (e) {
      if (current === selection.current) setError(failureText(e));
    }
  }
  async function update(fn: () => Promise<unknown>) {
    if (!org || !detail || busy) return;
    setBusy(true);
    try {
      await fn();
      await show(org);
    } catch (e) {
      setError(failureText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <button
        onClick={() =>
          flow<Membership[]>('myOrganizations')
            .then(setList)
            .catch((e) => setError(failureText(e)))
        }
      >
        Your organizations
      </button>
      {list && (
        <div>
          {list.length ? (
            list.map((o) => (
              <p key={o.id}>
                {o.name} · {o.role}{' '}
                {o.role === 'ADMIN' && (
                  <button disabled={busy} onClick={() => show(o)}>
                    Manage members and profile
                  </button>
                )}
              </p>
            ))
          ) : (
            <p>No organization memberships.</p>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {org && detail && (
        <>
          <h3>{org.name}</h3>
          {detail.members.map((m) => (
            <div key={m.id}>
              {m.email} · {m.role} · {m.active ? 'Active' : 'Removed'}
              {org.kind !== 'ANGEL' && (
                <>
                  {(m.active
                    ? [m.role === 'ADMIN' ? 'demote' : 'promote', 'remove']
                    : ['restore']
                  ).map((op) => (
                    <button
                      key={op}
                      disabled={busy}
                      onClick={() =>
                        update(() =>
                          flow('membership', {
                            id: org.id,
                            member: m.id,
                            operation: op,
                            requestKey: crypto.randomUUID(),
                          }),
                        )
                      }
                    >
                      {op}
                    </button>
                  ))}
                </>
              )}
            </div>
          ))}
          {editing ? (
            <>
              <Questions
                type={org.kind === 'STARTUP' ? 'startup' : 'investor'}
                forms={forms}
                questions={forms.forms[org.kind === 'STARTUP' ? 'ORG_STARTUP' : 'ORG_INVESTOR']}
                answers={answers}
                change={setAnswers}
              />
              <button
                disabled={busy}
                onClick={() =>
                  update(() =>
                    flow('org', {
                      type: org.kind === 'STARTUP' ? 'startup' : 'investor',
                      org: { mode: 'EXISTING', id: org.id },
                      org_answers: answers,
                      requestKey: crypto.randomUUID(),
                    }),
                  )
                }
              >
                Save event profile
              </button>
            </>
          ) : (
            <button
              onClick={() => {
                setAnswers(detail.profile || {});
                setEditing(true);
              }}
            >
              Edit event profile
            </button>
          )}
        </>
      )}
    </section>
  );
}
