import { useEffect, useState } from 'react';
import { api, ApiError } from './client';

export type Answers = Record<string, string | boolean | number | string[] | null>;
export interface Question {
  key: string;
  label: string;
  kind: string;
  set?: string;
  type?: string;
  limit?: number;
  other?: boolean;
  when?: string;
  optional?: boolean;
  carry?: boolean;
}
export interface Forms {
  event: string;
  deadline: string;
  closesAt: string;
  versions: Record<string, string>;
  holdsTicket: boolean;
  forms: Record<string, Question[]>;
  sets: Record<string, string[]>;
  prefill: Answers;
}
export interface OrgChoice {
  mode: 'CREATE' | 'JOIN' | 'EXISTING';
  id?: string;
  kind?: string;
  name?: string;
  website?: string;
}
export interface ProfileData {
  name: string;
  org?: OrgChoice;
  org_answers?: Answers;
  answers: Answers;
  consents: Record<string, boolean>;
  versions: Record<string, string>;
}
export const flow = <T,>(action: string, data: unknown = {}) =>
  api<T>('/ticket-flow/' + action, 'POST', data);
export const jst = (value: string) =>
  new Date(value).toLocaleString('en-GB', {
    timeZone: 'Asia/Tokyo',
    dateStyle: 'medium',
    timeStyle: 'short',
  }) + ' JST';
export function fieldMessages(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(
    (error.details?.field_errors || []).map((e) => [
      e.path,
      e.code.toLowerCase().replaceAll('_', ' '),
    ]),
  );
}
export function failureText(error: unknown) {
  if (error instanceof ApiError && error.details?.field_errors?.length)
    return error.details.field_errors
      .map((i) => i.path + ' — ' + i.code.toLowerCase().replaceAll('_', ' '))
      .join('\n');
  return error instanceof Error ? error.message : 'Request failed';
}
const optionLabels: Record<string, string> = {
  PRE_SEED: 'Pre-seed',
  SEED: 'Seed',
  SERIES_A: 'Series A',
  SERIES_B_PLUS: 'Series B+',
  AI_ML: 'AI / Machine Learning',
  SAAS_ENTERPRISE: 'SaaS / Enterprise Software',
  FINTECH: 'Fintech',
  HEALTH_BIO: 'Healthcare / Biotech',
  CLIMATE_ENERGY: 'Climate / Energy',
  MOBILITY: 'Mobility',
  ROBOTICS_HARDWARE: 'Robotics / Hardware',
  DEEP_TECH: 'Deep Tech',
  CONSUMER_ECOMMERCE: 'Consumer / E-commerce',
  FOOD_AGRI: 'Food / Agritech',
  EDUCATION: 'Education',
  REAL_ESTATE_CONSTRUCTION: 'Real Estate / Construction',
  MEDIA_ENTERTAINMENT_GAMING: 'Media / Entertainment / Gaming',
  WEB3: 'Web3',
  OTHER: 'Other',
  VC: 'VC — invests in startups from a fund',
  CVC: 'Corporate venture capital',
  ANGEL: 'Angel investor',
  FAMILY_OFFICE: 'Family office',
  LP: 'LP — invests in VC funds',
  ACCELERATOR_INCUBATOR: 'Accelerator / Incubator',
  GOVERNMENT_PUBLIC: 'Government / Public fund',
  JPY: 'JPY',
  USD: 'USD',
  EUR: 'EUR',
  GBP: 'GBP',
  LINKEDIN: 'LinkedIn',
};
function optionLabel(value: string) {
  return (
    optionLabels[value] ||
    value
      .toLowerCase()
      .replaceAll('_', ' ')
      .replace(/^./, (c) => c.toUpperCase())
  );
}
export function Questions({
  questions,
  forms,
  type,
  answers,
  change,
  buyerKeys = [],
  sender = 'the sender',
  errors = {},
  path = 'answers',
}: {
  questions: Question[];
  forms: Forms;
  type: string;
  answers: Answers;
  change: (next: Answers) => void;
  buyerKeys?: string[];
  sender?: string;
  errors?: Record<string, string>;
  path?: string;
}) {
  const set = (key: string, value: Answers[string]) => change({ ...answers, [key]: value });
  return (
    <>
      {questions
        .filter((q) => (!q.type || q.type === type) && (!q.when || answers[q.when] === true))
        .map((q) => {
          const v = answers[q.key];
          const options = forms.sets[q.set || ''] || [];
          const label = q.label.replaceAll('{event_name}', forms.event);
          return (
            <div key={q.key}>
              <label>
                {label}
                {q.optional ? ' (optional)' : ''}
                {q.kind === 'boolean' ? (
                  <select
                    value={v == null ? '' : String(v)}
                    onChange={(e) =>
                      set(q.key, e.target.value === '' ? null : e.target.value === 'true')
                    }
                  >
                    <option value="">Choose an answer</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                ) : q.kind === 'multi' ? (
                  <select
                    multiple
                    aria-label={label}
                    value={Array.isArray(v) ? v : []}
                    onChange={(e) =>
                      set(
                        q.key,
                        Array.from(e.target.selectedOptions, (o) => o.value),
                      )
                    }
                  >
                    {options.map((o) => (
                      <option key={o} value={o}>
                        {optionLabel(o)}
                      </option>
                    ))}
                  </select>
                ) : q.set ? (
                  <select value={String(v ?? '')} onChange={(e) => set(q.key, e.target.value)}>
                    <option value="">Choose an answer</option>
                    {options.map((o) => (
                      <option key={o} value={o}>
                        {q.kind === 'country'
                          ? new Intl.DisplayNames(['en'], { type: 'region' }).of(o)
                          : optionLabel(o)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={q.kind === 'amount' ? 'number' : 'text'}
                    min={q.kind === 'amount' ? 0 : undefined}
                    value={String(v ?? '')}
                    onChange={(e) =>
                      set(
                        q.key,
                        q.kind === 'amount' && e.target.value !== ''
                          ? Number(e.target.value)
                          : e.target.value,
                      )
                    }
                  />
                )}
              </label>
              {q.other && (v === 'OTHER' || (Array.isArray(v) && v.includes('OTHER'))) && (
                <label>
                  Please specify
                  <input
                    value={String(answers[q.key + '__other'] || '')}
                    onChange={(e) => set(q.key + '__other', e.target.value)}
                  />
                </label>
              )}
              {errors[path + '.' + q.key] && (
                <small role="alert">{errors[path + '.' + q.key]}</small>
              )}
              {errors[path + '.' + q.key + '__other'] && (
                <small role="alert">{errors[path + '.' + q.key + '__other']}</small>
              )}
              {buyerKeys.includes(q.key) && <small>Added by {sender} — please check.</small>}
            </div>
          );
        })}
    </>
  );
}
interface Org {
  id: string;
  name: string;
  kind: string;
  domain: string;
  member: boolean;
  complete: boolean;
  duplicate: boolean;
  prefill?: Answers;
}
export function HolderProfile({
  forms,
  type,
  orgTypes,
  value,
  onChange,
  buyerKeys,
  sender,
  errors = {},
  searchHint = '',
}: {
  forms: Forms;
  type: string;
  orgTypes: string[];
  value: ProfileData;
  onChange: (v: ProfileData) => void;
  buyerKeys?: string[];
  sender?: string;
  errors?: Record<string, string>;
  searchHint?: string;
}) {
  const [search, setSearch] = useState(searchHint),
    [options, setOptions] = useState<Org[]>([]),
    [error, setError] = useState('');
  const update = (data: Partial<ProfileData>) => onChange({ ...value, ...data });
  useEffect(() => {
    let active = true;
    if (!orgTypes.length) return;
    const timer = setTimeout(
      () =>
        flow<Org[]>('organizations', { type, search, website: value.org?.website })
          .then((rows) => {
            if (active) {
              setOptions(rows);
              setError('');
            }
          })
          .catch((e) => {
            if (active) setError(failureText(e));
          }),
      150,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [type, search, orgTypes.length, value.org?.website]);
  const picked = options.find((o) => o.id === value.org?.id);
  return (
    <div className="ticket-form">
      <label>
        Badge name
        <input
          value={value.name}
          onChange={(e) => update({ name: e.target.value })}
          autoComplete="name"
        />
      </label>
      {!!orgTypes.length && (
        <fieldset>
          <legend>Your organization</legend>
          {errors.org && <small role="alert">{errors.org}</small>}
          <label>
            Find by name or domain
            <input value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          {error && <p role="alert">{error}</p>}
          <label>
            Organization
            <select
              value={value.org?.mode === 'CREATE' ? 'new' : value.org?.id || ''}
              onChange={(e) => {
                const found = options.find((o) => o.id === e.target.value);
                update({
                  org: found
                    ? { mode: found.member ? 'EXISTING' : 'JOIN', id: found.id }
                    : e.target.value === 'new'
                      ? { mode: 'CREATE', kind: orgTypes[0], name: search }
                      : undefined,
                  org_answers: found?.complete ? undefined : found?.prefill || {},
                });
              }}
            >
              <option value="">Select an organization</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.member ? 'Your organization' : 'Join'} · {o.name} ·{' '}
                  {o.complete ? 'Complete' : 'Needs details'}
                </option>
              ))}
              <option value="new">Create new organization</option>
            </select>
          </label>
          {value.org?.mode === 'CREATE' && (
            <>
              <label>
                Organization type
                <select
                  value={value.org.kind}
                  onChange={(e) =>
                    update({
                      org: { ...value.org!, kind: e.target.value },
                      org_answers:
                        (value.org?.kind === 'STARTUP') === (e.target.value === 'STARTUP')
                          ? value.org_answers
                          : {},
                    })
                  }
                >
                  {orgTypes.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </label>
              <label>
                Organization name
                <input
                  value={value.org.name || ''}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    update({ org: { ...value.org!, name: e.target.value } });
                  }}
                />
              </label>
              <label>
                Website
                <input
                  value={value.org.website || ''}
                  onChange={(e) => update({ org: { ...value.org!, website: e.target.value } })}
                />
              </label>
              {options.some((o) => o.duplicate) && (
                <p>
                  {options
                    .filter((o) => o.duplicate)
                    .map((o) => (
                      <span key={o.id}>
                        Looks like {o.name} already exists.{' '}
                        <button
                          type="button"
                          onClick={() =>
                            update({
                              org: { mode: o.member ? 'EXISTING' : 'JOIN', id: o.id },
                              org_answers: o.complete ? undefined : o.prefill || {},
                            })
                          }
                        >
                          Join {o.name}
                        </button>{' '}
                      </span>
                    ))}
                  You can continue to create a new organization anyway.
                </p>
              )}
            </>
          )}
          {picked?.complete ? (
            <p>{picked.name} has a completed event profile.</p>
          ) : (
            value.org &&
            value.org_answers !== undefined && (
              <Questions
                errors={errors}
                path="org_answers"
                questions={
                  forms.forms[
                    (value.org?.kind || picked?.kind) === 'STARTUP' ? 'ORG_STARTUP' : 'ORG_INVESTOR'
                  ]
                }
                forms={forms}
                type={type}
                answers={value.org_answers}
                change={(a) => update({ org_answers: a })}
              />
            )
          )}
        </fieldset>
      )}
      <Questions
        questions={forms.forms.PERSON_COMMON}
        errors={errors}
        forms={forms}
        type={type}
        answers={value.answers}
        change={(answers) => update({ answers })}
        buyerKeys={buyerKeys}
        sender={sender}
      />
      <label>
        <input
          type="checkbox"
          checked={!!value.consents.TERMS_OF_USE}
          onChange={(e) =>
            update({ consents: { ...value.consents, TERMS_OF_USE: e.target.checked } })
          }
        />{' '}
        I agree to the event terms of use ({forms.versions.TERMS_OF_USE}).
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!value.consents.PROFILE_SHARING}
          onChange={(e) =>
            update({ consents: { ...value.consents, PROFILE_SHARING: e.target.checked } })
          }
        />{' '}
        I agree to share my networking profile with event participants (
        {forms.versions.PROFILE_SHARING}).
      </label>
    </div>
  );
}
