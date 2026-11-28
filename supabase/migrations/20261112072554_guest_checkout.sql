begin;

-- Checkout can precede Auth signup. Only a verified email can claim ownership.
alter table public.orders alter column buyer_id drop not null;
alter table public.orders add column guest_checkout boolean not null default false;
create unique index guest_checkout_request on public.orders(event_id,request_key) where guest_checkout;
create index unclaimed_order_email on public.orders(lower(buyer_email),event_id) where buyer_id is null;
alter table public.tickets alter column holder_id drop not null;
alter table public.tickets add constraint unclaimed_purchase_only check(holder_id is not null or issuance_source='purchase');

-- Still reachable only through the service-role API; quoting does not require sign-in.
create or replace function ticketing_private.discount_quote(p_user uuid,p_data jsonb,p_order uuid default null)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare ev events; dc discount_codes; subtotal bigint; eligible bigint; saving bigint; begin
 if p_user is not null and not exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null) then raise exception 'Verified sign-in required' using errcode='28000'; end if;
 select * into ev from events where slug='takeoff-tokyo-2027';
 if not ev.sales_enabled or now()>=ev.starts_at then raise exception 'Sales are not open'; end if;
 select * into dc from discount_codes where event_id=ev.id and code=upper(trim(p_data->>'discountCode')) and active and deleted_at is null for update;
 if not found then raise exception 'Discount code is invalid or inactive'; end if;
 if p_order is null then
  if jsonb_typeof(p_data->'qty') is distinct from 'object' then raise exception 'Invalid ticket selection'; end if;
  if exists(select 1 from jsonb_each_text(p_data->'qty') where key not in ('startup','investor') or value !~ '^[0-9]{1,3}$') then raise exception 'Invalid ticket selection'; end if;
  if (select sum(value::integer) from jsonb_each_text(p_data->'qty')) not between 1 and 100 then raise exception 'Select 1–100 tickets'; end if;
  select sum(pp.amount*(p_data->'qty'->>tt.code)::integer),
   sum(case when dt.discount_id is not null then pp.amount*(p_data->'qty'->>tt.code)::integer else 0 end)
   into subtotal,eligible from ticket_types tt join ticket_prices pp on pp.ticket_type_id=tt.id and pp.active
   left join discount_ticket_types dt on dt.ticket_type_id=tt.id and dt.discount_id=dc.id
   where tt.event_id=ev.id and tt.public_purchase and coalesce((p_data->'qty'->>tt.code)::integer,0)>0;
 else
  select sum(i.unit_amount*i.quantity),sum(case when dt.discount_id is not null then i.unit_amount*i.quantity else 0 end)
   into subtotal,eligible from order_items i left join discount_ticket_types dt on dt.ticket_type_id=i.ticket_type_id and dt.discount_id=dc.id where i.order_id=p_order;
 end if;
 if coalesce(eligible,0)<=0 then raise exception 'This code does not apply to the selected tickets'; end if;
 saving:=round(eligible::numeric*dc.percentage/100);
 return jsonb_build_object('ticketTypeIds',(select jsonb_agg(ticket_type_id) from discount_ticket_types where discount_id=dc.id),'discountId',dc.id,'code',dc.code,'percentage',dc.percentage,'subtotal',subtotal,'discountAmount',saving,'total',subtotal-saving,'currency','JPY');
end $$;

create function ticketing_private.guest_checkout(p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path=public,extensions as $$
declare ev events; ord orders; item record; quantity integer:=0; subtotal bigint; quote jsonb; begin
 select * into ev from events where slug='takeoff-tokyo-2027';
 if p_action='order:link' then
  select * into ord from orders where id=(p_data->>'id')::uuid and event_id=ev.id
   and guest_checkout and request_key=(p_data->>'requestKey')::uuid for update;
  if not found then raise exception 'Order not found' using errcode='P0002'; end if;
  if ord.stripe_session_id is not null and ord.stripe_session_id<>p_data->>'sessionId' then raise exception 'Checkout session mismatch'; end if;
  update orders set stripe_session_id=p_data->>'sessionId',checkout_url=p_data->>'url' where id=ord.id;
  return jsonb_build_object('id',ord.id);
 end if;
 if p_action<>'order:create' then raise exception 'Unknown checkout operation'; end if;
 if not ev.sales_enabled or now()>=ev.starts_at then raise exception 'Sales are not open'; end if;
 if length(trim(coalesce(p_data->>'name',''))) not between 1 and 200 then raise exception 'Buyer name required'; end if;
 if length(coalesce(p_data->>'email','')) not between 3 and 254 or p_data->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Buyer email required'; end if;
 if p_data->>'requestKey' is null then raise exception 'Checkout request key required'; end if;
 -- A checkout retry remains the same purchase even after the email owner signs in.
 perform pg_advisory_xact_lock(hashtextextended('guest:'||ev.id::text||(p_data->>'requestKey'),0));
 select * into ord from orders where event_id=ev.id and guest_checkout and request_key=(p_data->>'requestKey')::uuid;
 if found then
  if ord.request_data<>p_data then raise exception 'Idempotency key already used for another selection'; end if;
 else
  if jsonb_typeof(p_data->'qty') is distinct from 'object' then raise exception 'Select tickets'; end if;
  for item in select key,value from jsonb_each_text(p_data->'qty') loop
   if item.key not in ('startup','investor') or item.value is null or item.value !~ '^[0-9]{1,3}$' then raise exception 'Invalid ticket selection'; end if;
   quantity:=quantity+item.value::integer;
   if item.value::integer>100 then raise exception 'Maximum 100 tickets'; end if;
   if item.value::integer=0 then continue; end if;
   if not exists(select 1 from ticket_prices pp join ticket_types tt on tt.id=pp.ticket_type_id where tt.event_id=ev.id and tt.code=item.key and tt.public_purchase and pp.active) then raise exception 'Ticket price not configured'; end if;
  end loop;
  if quantity not between 1 and 100 then raise exception 'Select 1–100 tickets'; end if;
  select sum(pp.amount*(p_data->'qty'->>tt.code)::integer) into subtotal
   from ticket_types tt join ticket_prices pp on pp.ticket_type_id=tt.id and pp.active
   where tt.event_id=ev.id and tt.public_purchase and coalesce((p_data->'qty'->>tt.code)::integer,0)>0;
  insert into orders(event_id,buyer_name,buyer_email,total_amount,request_key,request_data,guest_checkout)
   values(ev.id,trim(p_data->>'name'),lower(trim(p_data->>'email')),subtotal,(p_data->>'requestKey')::uuid,p_data,true) returning * into ord;
  insert into order_items(order_id,ticket_type_id,price_id,quantity,unit_amount,label,stripe_price_id)
   select ord.id,tt.id,pp.id,(p_data->'qty'->>tt.code)::integer,pp.amount,tt.label,pp.stripe_price_id
   from ticket_types tt join ticket_prices pp on pp.ticket_type_id=tt.id and pp.active
   where tt.event_id=ev.id and tt.public_purchase and coalesce((p_data->'qty'->>tt.code)::integer,0)>0;
  if coalesce(trim(p_data->>'discountCode'),'')<>'' then
   quote:=ticketing_private.discount_quote(null,p_data,ord.id);
   update orders set discount_ticket_type_ids=array(select jsonb_array_elements_text(quote->'ticketTypeIds')::uuid),discount_id=(quote->>'discountId')::uuid,
    discount_code=quote->>'code',discount_percentage=(quote->>'percentage')::numeric,discount_amount=(quote->>'discountAmount')::bigint,total_amount=(quote->>'total')::bigint
    where id=ord.id returning * into ord;
  end if;
 end if;
 return to_jsonb(ord)||jsonb_build_object('items',(select jsonb_agg(to_jsonb(i)) from order_items i where order_id=ord.id));
end $$;

create function ticketing_private.claim_purchases(p_user uuid) returns void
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
   where i.order_id=ord.id and t.order_item_id=i.id and t.holder_id is null;
 end loop;
end $$;

create or replace function public.ticket_command(p_action text,p_user uuid,p_data jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$ begin
 if p_user is null and p_action in ('order:create','order:link') then return ticketing_private.guest_checkout(p_action,p_data); end if;
 if p_action in ('me','tickets:list','order:get') then perform ticketing_private.claim_purchases(p_user); end if;
 -- The original command assumes a non-null holder. Check positive ownership
 -- before delegating holder operations, including tickets awaiting email claim.
 if p_action in ('attendee:save','qr','transfer:create') then
  perform 1 from public.tickets where id=(p_data->>'id')::uuid and holder_id=p_user for update;
  if not found then raise exception 'Ticket belongs to another holder' using errcode='42501'; end if;
 end if;
 if p_action='order:create' then return ticketing_private.discount_checkout(p_user,p_data);
 elsif p_action='discount:quote' then return ticketing_private.discount_quote(p_user,p_data);
 elsif p_action like 'discount:%' then return ticketing_private.discount_admin(p_action,p_user,p_data);
 else return ticketing_private.ticket_command(p_action,p_user,p_data); end if;
end $$;

-- Paid guest registrations remain visible to staff before email verification.
create or replace function ticketing_private.admin_read(p_user uuid,p_kind text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare ev uuid; result jsonb; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null) then raise exception 'Admin required' using errcode='42501'; end if;
 if p_kind='types' then
  return jsonb_build_object('salesEnabled',(select sales_enabled from events where id=ev),'ticketTypes',coalesce((select jsonb_agg(to_jsonb(tt)||jsonb_build_object('prices',coalesce((select jsonb_agg(to_jsonb(pp) order by pp.created_at desc) from ticket_prices pp where pp.ticket_type_id=tt.id),'[]'::jsonb))) from ticket_types tt where event_id=ev),'[]'::jsonb));
 end if;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]'::jsonb) into result from (
 select t.id,t.created_at,t.status,t.holder_id,tt.code,coalesce(a.full_name,u.email,o.buyer_name) as full_name,coalesce(u.email,o.buyer_email) as email,coalesce(o.status,'not_applicable') as payment_status,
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
 and (coalesce(p_data->>'q','')='' or strpos(lower(coalesce(a.full_name,o.buyer_name,'')||' '||coalesce(u.email,o.buyer_email,'')||' '||t.id::text),lower(p_data->>'q'))>0)
 and (coalesce(p_data->>'checkin','')='' or exists(select 1 from ticket_checkins c join event_days ed on ed.id=c.event_day_id where c.ticket_id=t.id and ed.day=(p_data->>'day')::date)=(p_data->>'checkin'='yes'))
 order by t.created_at desc,t.id limit 101 offset greatest(0,coalesce((p_data->>'offset')::integer,0))
 ) x;
 if p_kind='detail' then
  if jsonb_array_length(result)=0 then raise exception 'Registration not found' using errcode='P0002'; end if;
  return result->0;
 end if;
 return jsonb_build_object('tickets',(select coalesce(jsonb_agg(value),'[]'::jsonb) from jsonb_array_elements(result) with ordinality x(value,n) where n<=100),'hasMore',jsonb_array_length(result)>100);
end $$;
create or replace function public.admin_read(p_user uuid,p_kind text,p_data jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$ select ticketing_private.admin_read(p_user,p_kind,p_data); $$;
revoke all on function public.admin_read(uuid,text,jsonb),ticketing_private.admin_read(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.admin_read(uuid,text,jsonb),ticketing_private.admin_read(uuid,text,jsonb) to service_role;

revoke all on function ticketing_private.guest_checkout(text,jsonb),ticketing_private.claim_purchases(uuid) from public,anon,authenticated;
grant execute on function ticketing_private.guest_checkout(text,jsonb),ticketing_private.claim_purchases(uuid) to service_role;
commit;
