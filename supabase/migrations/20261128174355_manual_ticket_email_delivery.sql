begin;

create or replace function ticketing_private.admin_registration(p_user uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  ev uuid;
  tk tickets;
  typ ticket_types;
  recipient text;
  details jsonb;
  request_id uuid := (p_data->>'requestKey')::uuid;
  prior ticketing_private.registration_requests;
  mail_key text;
  selected_id uuid;
  selected_count integer := 0;
  address text := lower(trim(p_data->>'email'));
  registrant text := trim(p_data->>'name');
begin
  select s.event_id into ev from event_staff s join events e on e.id=s.event_id
    join auth.users u on u.id=s.user_id
    where e.slug='takeoff-tokyo-2027' and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null;
  if ev is null then raise exception 'Admin required' using errcode='42501'; end if;

  if p_action in ('create','resend','resend_selected') and request_id is null then
    raise exception 'Request key required' using errcode='22023';
  end if;
  if p_action='resend_selected' then
    if jsonb_typeof(p_data->'ids') is distinct from 'array' then
      raise exception 'Select ticket registrations' using errcode='22023';
    end if;
    if jsonb_array_length(p_data->'ids') not between 1 and 100 then
      raise exception 'Select between 1 and 100 registrations' using errcode='22023';
    end if;
    -- Lock tickets in a consistent order across overlapping selections. A missing
    -- ticket rolls back the batch, and retries reuse each ticket's delivery key.
    for selected_id in
      select distinct value::uuid from jsonb_array_elements_text(p_data->'ids') order by 1
    loop
      perform ticketing_private.admin_registration(p_user,'resend',
        jsonb_build_object('id',selected_id,'requestKey',request_id));
      selected_count := selected_count + 1;
    end loop;
    return jsonb_build_object('queued',selected_count);
  end if;
  if p_action='create' then
    perform pg_advisory_xact_lock(hashtextextended(request_id::text,31));
    select * into prior from ticketing_private.registration_requests where request_key=request_id;
    if found then
      if prior.request_data is distinct from p_data or not exists (
        select 1 from tickets where id=prior.ticket_id and issued_by=p_user and event_id=ev
      ) then raise exception 'Request key already used for another registration'; end if;
      return jsonb_build_object('id',prior.ticket_id);
    end if;
  elsif p_action in ('edit','resend') then
    select * into tk from tickets where id=(p_data->>'id')::uuid and event_id=ev for update;
    if not found then raise exception 'Registration not found' using errcode='P0002'; end if;
    details := ticketing_private.admin_read(p_user,'detail',jsonb_build_object('id',tk.id));
    recipient := details->>'email';
    if p_action='resend' then
      mail_key := 'registration:'||tk.id||':'||request_id;
      insert into email_outbox(dedupe_key,recipient,template,payload)
        values (mail_key,recipient,'registration',
          jsonb_build_object('ticketId',tk.id,'status',tk.status))
        on conflict(dedupe_key) do nothing;
      if not found then
        select m.recipient into recipient from email_outbox m where m.dedupe_key=mail_key;
      end if;
      return jsonb_build_object('queued',true,'email',recipient);
    end if;
    if details->>'email' is distinct from p_data->>'previousEmail'
       or details->'attendee'->>'updated_at' is distinct from p_data->>'previousUpdate' then
      raise exception 'Registration has changed. Reload the page to edit the latest details.';
    end if;
  else
    raise exception 'Unknown registration action' using errcode='22023';
  end if;

  if length(coalesce(registrant,'')) not between 1 and 200 or length(coalesce(address,'')) not between 3 and 254
     or address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Valid name and email required' using errcode='22023';
  end if;
  select * into typ from ticket_types where event_id=ev and code=p_data->>'type'
    and (deleted_at is null or id=tk.ticket_type_id) for share;
  if not found then raise exception 'Ticket type unavailable'; end if;

  if p_action='create' then
    insert into tickets(event_id,ticket_type_id,issued_by,issuance_source,pending_holder_email)
      values(ev,typ.id,p_user,'admin',address) returning * into tk;
    insert into ticketing_private.registration_requests values(request_id,tk.id,p_data);
  else
    if address is distinct from lower(recipient) or typ.id<>tk.ticket_type_id then
      update ticket_transfers set status='canceled' where ticket_id=tk.id and status='pending';
      update ticket_credentials set revoked_at=now() where ticket_id=tk.id and revoked_at is null;
      delete from startup_profiles where ticket_id=tk.id;
      delete from investor_profiles where ticket_id=tk.id;
    end if;
    update tickets set ticket_type_id=typ.id,
      holder_id=case when address=lower(recipient) then holder_id end,
      pending_holder_email=case when address=lower(recipient) then pending_holder_email else address end
      where id=tk.id;
  end if;
  insert into ticket_attendees(ticket_id,full_name,email,company,role)
    values(tk.id,registrant,address,nullif(p_data->>'company',''),nullif(p_data->>'role',''))
    on conflict(ticket_id) do update set full_name=excluded.full_name,email=excluded.email,
      company=excluded.company,role=excluded.role,updated_at=clock_timestamp();
  return jsonb_build_object('id',tk.id);
end $$;

create or replace function public.issue_crew_ticket(p_user uuid, p_name text, p_email text, p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  prior public.crew_issuance_requests;
  issued public.tickets;
  issued_event uuid;
  crew_type uuid;
  holder uuid;
begin
  select s.event_id into issued_event from public.event_staff s join public.events e on e.id = s.event_id
    join auth.users u on u.id = s.user_id
    where e.slug = 'takeoff-tokyo-2027' and s.user_id = p_user
      and s.role = 'admin' and u.email_confirmed_at is not null;
  if not found then
    raise exception 'Admin required' using errcode = '42501';
  end if;
  if p_request_key is null then
    raise exception 'Crew issuance request key required' using errcode = '22023';
  end if;

  -- Hold retries until the first issuance commits.
  perform pg_advisory_xact_lock(hashtextextended(p_request_key::text, 30));
  select * into prior from public.crew_issuance_requests where request_key = p_request_key;
  if found then
    select * into strict issued from public.tickets where id = prior.ticket_id;
    if issued.issued_by is distinct from p_user or prior.recipient_name is distinct from p_name
       or prior.recipient_email is distinct from p_email then
      raise exception 'Crew issuance request key already used for a different request';
    end if;
    return to_jsonb(issued);
  end if;

  select t.id into crew_type from public.ticket_types t
    where t.event_id=issued_event and t.code='crew' and t.deleted_at is null for share;
  if not found then raise exception 'Crew ticket type has been deleted'; end if;
  select u.id into holder from auth.users u
    where lower(u.email)=lower(p_email) and u.email_confirmed_at is not null;
  if not found then raise exception 'Recipient must sign in once before Crew issuance'; end if;
  insert into public.tickets(event_id,ticket_type_id,holder_id,issuance_source,issued_by)
    values(issued_event,crew_type,holder,'crew',p_user) returning * into issued;
  insert into public.ticket_attendees(ticket_id,full_name,email)
    values(issued.id,trim(p_name),lower(p_email));
  insert into public.crew_issuance_requests(request_key, ticket_id, recipient_name, recipient_email)
    values (p_request_key, issued.id, p_name, p_email);
  return to_jsonb(issued);
end $$;

commit;
