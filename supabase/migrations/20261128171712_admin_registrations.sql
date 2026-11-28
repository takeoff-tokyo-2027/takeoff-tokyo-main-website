begin;

alter table public.tickets
  add column pending_holder_email text,
  drop constraint unclaimed_purchase_only,
  drop constraint tickets_issuance_source_check,
  drop constraint tickets_check,
  add constraint tickets_issuance check (
    (issuance_source='purchase' and order_item_id is not null and item_sequence > 0) or
    (issuance_source in ('crew','admin') and issued_by is not null and order_item_id is null and item_sequence is null)
  ),
  add constraint tickets_holder check (
    (holder_id is not null and pending_holder_email is null) or
    (holder_id is null and (pending_holder_email is not null or issuance_source='purchase'))
  );
create index tickets_pending_email on public.tickets(pending_holder_email) where pending_holder_email is not null;

alter table public.email_outbox drop constraint email_outbox_template_check;
alter table public.email_outbox add constraint email_outbox_template_check
  check(template in ('purchase','transfer','accepted','crew','sponsor','registration'));

create table ticketing_private.registration_requests (
  request_key uuid primary key,
  ticket_id uuid not null references public.tickets,
  request_data jsonb not null
);
alter table ticketing_private.registration_requests enable row level security;

-- A ticket can be assigned independently of the original buyer and other tickets in the order.
create or replace function ticketing_private.claim_purchases(p_user uuid) returns void
language plpgsql security definer set search_path=public as $$
declare usr auth.users; ord orders; begin
 select * into usr from auth.users where id=p_user and email_confirmed_at is not null;
 if usr.id is null then raise exception 'Verified sign-in required' using errcode='28000'; end if;
 -- Match the Auth email, never browser-supplied email or user metadata. Lock each
 -- order before its tickets, just as fulfillment does, to serialize races.
 for ord in select o.* from orders o join events e on e.id=o.event_id
  where e.slug='takeoff-tokyo-2027' and o.buyer_id is null and lower(o.buyer_email)=lower(usr.email)
  order by o.id for update of o loop
  update orders set buyer_id=p_user where id=ord.id;
  update tickets t set holder_id=p_user from order_items i
   where i.order_id=ord.id and t.order_item_id=i.id and t.holder_id is null and t.pending_holder_email is null;
 end loop;
 update tickets t set holder_id=p_user, pending_holder_email=null
 from events e where t.event_id=e.id and e.slug='takeoff-tokyo-2027'
 and t.pending_holder_email=lower(usr.email) and t.holder_id is null;
end $$;

create or replace function ticketing_private.email_access(p_email text) returns jsonb
language sql stable security definer set search_path=public as $$
 with event as (select id,starts_at from events where slug='takeoff-tokyo-2027')
 select jsonb_build_object(
  'canAccessTickets',exists(
   select 1 from tickets t left join auth.users u on u.id=t.holder_id
   left join order_items i on i.id=t.order_item_id left join orders o on o.id=i.order_id
   where t.event_id=e.id and t.status<>'revoked' and
    (lower(u.email)=lower(trim(p_email)) or
     t.pending_holder_email=lower(trim(p_email)) or
     (t.holder_id is null and t.pending_holder_email is null and o.buyer_id is null and o.paid_at is not null and lower(o.buyer_email)=lower(trim(p_email))))),
  'canAccessOrders',exists(
   select 1 from orders o left join auth.users u on u.id=o.buyer_id
   where o.event_id=e.id and o.paid_at is not null and
    (lower(u.email)=lower(trim(p_email)) or (o.buyer_id is null and lower(o.buyer_email)=lower(trim(p_email))))),
  'hasPendingTransfer',exists(
   select 1 from ticket_transfers tr join tickets t on t.id=tr.ticket_id
   where t.event_id=e.id and t.status='active' and t.holder_id=tr.sender_id
    and tr.status='pending' and tr.expires_at>now() and now()<e.starts_at
    and lower(tr.recipient_email)=lower(trim(p_email))
    and not exists(select 1 from ticket_checkins c where c.ticket_id=t.id)),
  'staffRole',(select s.role from event_staff s join auth.users u on u.id=s.user_id
   where s.event_id=e.id and lower(u.email)=lower(trim(p_email)))
 ) from event e;
$$;

create or replace function ticketing_private.admin_read(p_user uuid,p_kind text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare ev uuid; result jsonb; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null) then raise exception 'Admin required' using errcode='42501'; end if;
 if p_kind='types' then
  return jsonb_build_object('salesEnabled',(select sales_enabled from events where id=ev),'ticketTypes',coalesce((select jsonb_agg(to_jsonb(tt)||jsonb_build_object('prices',coalesce((select jsonb_agg(to_jsonb(pp) order by pp.created_at desc) from ticket_prices pp where pp.ticket_type_id=tt.id),'[]'::jsonb))) from ticket_types tt where event_id=ev),'[]'::jsonb));
 end if;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]'::jsonb) into result from (
 select t.id,t.created_at,t.status,t.holder_id,tt.code,coalesce(a.full_name,u.email,o.buyer_name) as full_name,coalesce(u.email,t.pending_holder_email,o.buyer_email) as email,coalesce(o.status,'not_applicable') as payment_status,
 case when p_kind='detail' then to_jsonb(a)-'ticket_id' end as attendee,
 case when p_kind='detail' then (select to_jsonb(sp)-'ticket_id' from startup_profiles sp where ticket_id=t.id) end as startup,
 case when p_kind='detail' then (select (to_jsonb(ip)-'ticket_id')||jsonb_build_object('sectors',(select string_agg(sector_code,', ') from investor_profile_sectors where ticket_id=t.id)) from investor_profiles ip where ticket_id=t.id) end as investor,
 case when p_kind='detail' and o.id is not null then jsonb_build_object('order_id',o.id,'buyer_email',o.buyer_email,'buyer_name',o.buyer_name,'status',o.status,'total_jpy',o.total_amount,'discount_code',o.discount_code,'discount_jpy',o.discount_amount,'paid_at',o.paid_at) end as purchase,
 case when p_kind='detail' then coalesce((select jsonb_agg(jsonb_build_object('day',ed.day,'checked_in_at',c.checked_in_at) order by ed.day) from ticket_checkins c join event_days ed on ed.id=c.event_day_id where c.ticket_id=t.id),'[]'::jsonb) end as checkins
 from tickets t join ticket_types tt on tt.id=t.ticket_type_id left join auth.users u on u.id=t.holder_id
 left join ticket_attendees a on a.ticket_id=t.id left join order_items oi on oi.id=t.order_item_id left join orders o on o.id=oi.order_id
 where t.event_id=ev and (coalesce(p_data->>'id','')='' or t.id=(p_data->>'id')::uuid)
 and (coalesce(p_data->>'type','')='' or tt.code=p_data->>'type')
 and (coalesce(p_data->>'status','')='' or t.status=p_data->>'status')
 and (coalesce(p_data->>'payment','')='' or coalesce(o.status,'not_applicable')=p_data->>'payment')
 and (coalesce(p_data->>'q','')='' or strpos(lower(coalesce(a.full_name,o.buyer_name,'')||' '||coalesce(u.email,t.pending_holder_email,o.buyer_email,'')||' '||t.id::text),lower(p_data->>'q'))>0)
 and (coalesce(p_data->>'checkin','')='' or exists(select 1 from ticket_checkins c join event_days ed on ed.id=c.event_day_id where c.ticket_id=t.id and ed.day=(p_data->>'day')::date)=(p_data->>'checkin'='yes'))
 order by t.created_at desc,t.id limit 101 offset greatest(0,coalesce((p_data->>'offset')::integer,0))
 ) x;
 if p_kind='detail' then
  if jsonb_array_length(result)=0 then raise exception 'Registration not found' using errcode='P0002'; end if;
  return result->0;
 end if;
 return jsonb_build_object('tickets',(select coalesce(jsonb_agg(value),'[]'::jsonb) from jsonb_array_elements(result) with ordinality x(value,n) where n<=100),'hasMore',jsonb_array_length(result)>100);
end $$;

create function ticketing_private.admin_registration(p_user uuid, p_action text, p_data jsonb)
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
  address text := lower(trim(p_data->>'email'));
  registrant text := trim(p_data->>'name');
begin
  select s.event_id into ev from event_staff s join events e on e.id=s.event_id
    join auth.users u on u.id=s.user_id
    where e.slug='takeoff-tokyo-2027' and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null;
  if ev is null then raise exception 'Admin required' using errcode='42501'; end if;

  if p_action in ('create','resend') and request_id is null then
    raise exception 'Request key required' using errcode='22023';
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
    insert into email_outbox(dedupe_key,recipient,template,payload)
      values('registration:'||tk.id,address,'registration',jsonb_build_object('ticketId',tk.id,'status',tk.status));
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
create function public.admin_registration(p_user uuid,p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select ticketing_private.admin_registration(p_user,p_action,p_data);
$$;
revoke all on function public.admin_registration(uuid,text,jsonb),ticketing_private.admin_registration(uuid,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.admin_registration(uuid,text,jsonb),ticketing_private.admin_registration(uuid,text,jsonb)
  to service_role;

commit;
