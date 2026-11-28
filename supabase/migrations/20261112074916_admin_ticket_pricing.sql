begin;
alter table public.ticket_types drop constraint ticket_types_code_check;
alter table public.ticket_types add constraint ticket_types_code_check check(code ~ '^[a-z][a-z0-9_]{0,39}$');
alter table public.ticket_types add column deleted_at timestamptz, add column ever_purchased boolean not null default false,
 add column created_request_key uuid unique;
update public.ticket_types t set ever_purchased=true where exists(select 1 from public.order_items i join public.orders o on o.id=i.order_id where i.ticket_type_id=t.id and o.paid_at is not null);

create table public.ticket_price_changes (
 id uuid primary key default gen_random_uuid(), ticket_type_id uuid not null references public.ticket_types,
 request_key uuid not null, amount bigint not null check(amount between 1 and 99999999),
 base_price_id uuid references public.ticket_prices, stripe_price_id text,
 status text not null default 'pending' check(status in ('pending','applied','superseded')),
 created_by uuid not null references auth.users, created_at timestamptz not null default now(),
 unique(ticket_type_id,request_key)
);
create index price_changes_base_idx on public.ticket_price_changes(base_price_id);
create index price_changes_creator_idx on public.ticket_price_changes(created_by);
alter table public.ticket_price_changes enable row level security;
revoke all on public.ticket_price_changes from public,anon,authenticated;
grant select,insert,update on public.ticket_price_changes to service_role;

create function ticketing_private.protect_ticket_type() returns trigger language plpgsql security definer set search_path=public as $$ begin
 if tg_op='DELETE' or new.deleted_at is not null then
  if old.ever_purchased or exists(select 1 from order_items i join orders o on o.id=i.order_id where i.ticket_type_id=old.id and o.paid_at is not null) then
   -- Existing tombstones may acquire a purchase from an already-open checkout.
   if tg_op='DELETE' or old.deleted_at is null or new.deleted_at is distinct from old.deleted_at then raise exception 'Purchased ticket types cannot be deleted'; end if;
  end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 if new.code<>old.code or new.event_id<>old.event_id then raise exception 'Ticket codes and event are immutable'; end if;
 if old.ever_purchased and not new.ever_purchased then raise exception 'Purchase history cannot be cleared'; end if;
 return new;
end $$;
create trigger protect_ticket_type before update or delete on public.ticket_types for each row execute function ticketing_private.protect_ticket_type();

create function ticketing_private.record_ticket_purchase() returns trigger language plpgsql security definer set search_path=public as $$ begin
 if new.paid_at is not null and old.paid_at is null then
  update ticket_types set ever_purchased=true where id in(select ticket_type_id from order_items where order_id=new.id);
 end if;
 return new;
end $$;
create trigger record_ticket_purchase after update of paid_at on public.orders for each row execute function ticketing_private.record_ticket_purchase();

create function ticketing_private.immutable_price() returns trigger language plpgsql set search_path=public as $$ begin
 if (new.amount,new.currency,new.stripe_price_id,new.ticket_type_id) is distinct from (old.amount,old.currency,old.stripe_price_id,old.ticket_type_id) then raise exception 'Create a new price version instead of changing a historical price'; end if;
 return new;
end $$;
create trigger immutable_price before update on public.ticket_prices for each row execute function ticketing_private.immutable_price();

create function ticketing_private.ticket_selection(p_qty jsonb) returns void language plpgsql security definer set search_path=public as $$
declare ev uuid; n integer; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if jsonb_typeof(p_qty) is distinct from 'object' then raise exception 'Select tickets'; end if;
 if exists(select 1 from jsonb_each_text(p_qty) where key !~ '^[a-z][a-z0-9_]{0,39}$' or key='crew' or value is null or value !~ '^[0-9]{1,3}$') then raise exception 'Invalid ticket selection'; end if;
 select sum(value::integer) into n from jsonb_each_text(p_qty);
 if n is null or n not between 1 and 100 then raise exception 'Select 1–100 tickets'; end if;
 -- All catalog mutations take the same lock. KEY SHARE remains available to FK checks.
 perform t.id from ticket_types t where t.event_id=ev and t.code in(select key from jsonb_each_text(p_qty) where value::integer>0) order by t.id for no key update;
 if exists(select 1 from jsonb_each_text(p_qty) q where q.value::integer>0 and not exists(
  select 1 from ticket_types t join ticket_prices p on p.ticket_type_id=t.id and p.active
   where t.event_id=ev and t.code=q.key and t.public_purchase and t.deleted_at is null)) then raise exception 'Selected ticket is unavailable or unpriced'; end if;
end $$;

create function ticketing_private.ticket_catalog_admin(p_user uuid,p_action text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare ev events; tt ticket_types; op ticket_price_changes; current_price uuid; result jsonb; begin
 select * into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id where s.event_id=ev.id and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null) then raise exception 'Admin required' using errcode='42501'; end if;
 if p_action='list' then
  return jsonb_build_object('salesEnabled',ev.sales_enabled,'ticketTypes',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object(
   'purchase_count',(select count(distinct o.id) from order_items i join orders o on o.id=i.order_id where i.ticket_type_id=t.id and o.paid_at is not null),
   'prices',coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc,p.id) from ticket_prices p where p.ticket_type_id=t.id),'[]'::jsonb)) order by t.code) from ticket_types t where event_id=ev.id),'[]'::jsonb));
 elsif p_action='sales' then
  if jsonb_typeof(p_data->'enabled') is distinct from 'boolean' then raise exception 'Sales state required'; end if;
  if (p_data->>'enabled')::boolean and (now()>=ev.starts_at or not exists(select 1 from ticket_types t join ticket_prices p on p.ticket_type_id=t.id and p.active where t.event_id=ev.id and t.public_purchase and t.deleted_at is null)) then raise exception 'Configure and enable a priced ticket before opening sales'; end if;
  update events set sales_enabled=(p_data->>'enabled')::boolean where id=ev.id;
  return jsonb_build_object('saved',true);
 elsif p_action='create' then
  if coalesce(p_data->>'code','') !~ '^[a-z][a-z0-9_]{0,39}$' or p_data->>'code'='crew' then raise exception 'Choose a valid public ticket code'; end if;
  if length(trim(coalesce(p_data->>'label',''))) not between 1 and 120 then raise exception 'Ticket name required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('type:'||(p_data->>'requestKey'),0));
  select * into tt from ticket_types where created_request_key=(p_data->>'requestKey')::uuid;
  if found then
   if tt.event_id<>ev.id or tt.code<>p_data->>'code' or tt.label<>trim(p_data->>'label') then raise exception 'Request key already used'; end if;
   return to_jsonb(tt);
  end if;
  insert into ticket_types(event_id,code,label,public_purchase,transferable,created_request_key)
   values(ev.id,p_data->>'code',trim(p_data->>'label'),false,true,(p_data->>'requestKey')::uuid) returning * into tt;
  return to_jsonb(tt);
 end if;
 select * into tt from ticket_types where id=(p_data->>'id')::uuid and event_id=ev.id for no key update;
 if not found then raise exception 'Ticket type not found' using errcode='P0002'; end if;
 if p_action='restore' then
  update ticket_types set deleted_at=null,public_purchase=false where id=tt.id;
  return jsonb_build_object('restored',true);
 end if;
 if tt.deleted_at is not null then raise exception 'Restore this deleted type first'; end if;
 if p_action='update' then
  if length(trim(coalesce(p_data->>'label',''))) not between 1 and 120 then raise exception 'Ticket name required'; end if;
  if jsonb_typeof(p_data->'publicPurchase') is distinct from 'boolean' then raise exception 'Sale state required'; end if;
  if tt.code='crew' and (p_data->>'publicPurchase')::boolean then raise exception 'Crew is private and free'; end if;
  if (p_data->>'publicPurchase')::boolean and not exists(select 1 from ticket_prices where ticket_type_id=tt.id and active) then raise exception 'Set a price before enabling this type'; end if;
  update ticket_types set label=trim(p_data->>'label'),public_purchase=(p_data->>'publicPurchase')::boolean where id=tt.id returning * into tt;
  return to_jsonb(tt);
 elsif p_action='delete' then
  if tt.ever_purchased then raise exception 'Purchased ticket types cannot be deleted'; end if;
  update ticket_types set deleted_at=now(),public_purchase=false where id=tt.id;
  update ticket_prices set active=false where ticket_type_id=tt.id;
  return jsonb_build_object('deleted',true);
 elsif p_action='price:prepare' then
  if tt.code='crew' then raise exception 'Crew remains free'; end if;
  if (p_data->>'amount')::bigint not between 1 and 99999999 then raise exception 'Enter a whole-yen price from 1 to 99999999'; end if;
  select * into op from ticket_price_changes where ticket_type_id=tt.id and request_key=(p_data->>'requestKey')::uuid;
  if found then
   if op.amount<>(p_data->>'amount')::bigint then raise exception 'Request key already used for a different amount'; end if;
  else
   select id into current_price from ticket_prices where ticket_type_id=tt.id and active;
   insert into ticket_price_changes(ticket_type_id,request_key,amount,base_price_id,created_by)
    values(tt.id,(p_data->>'requestKey')::uuid,(p_data->>'amount')::bigint,current_price,p_user) returning * into op;
  end if;
  return to_jsonb(op)||jsonb_build_object('code',tt.code,'label',tt.label);
 elsif p_action='price:commit' then
  select * into op from ticket_price_changes where id=(p_data->>'operationId')::uuid and ticket_type_id=tt.id for update;
  if not found then raise exception 'Price operation not found'; end if;
  if op.status='applied' then return jsonb_build_object('applied',true); end if;
  select id into current_price from ticket_prices where ticket_type_id=tt.id and active;
  if op.status='superseded' or current_price is distinct from op.base_price_id then
   update ticket_price_changes set status='superseded',stripe_price_id=p_data->>'stripePriceId' where id=op.id;
   return jsonb_build_object('conflict',true);
  end if;
  if coalesce(p_data->>'stripePriceId','') !~ '^price_' then raise exception 'Stripe price is required'; end if;
  update ticket_prices set active=false where ticket_type_id=tt.id and active;
  insert into ticket_prices(ticket_type_id,amount,currency,stripe_price_id,active) values(tt.id,op.amount,'JPY',p_data->>'stripePriceId',true);
  update ticket_price_changes set status='applied',stripe_price_id=p_data->>'stripePriceId' where id=op.id;
  return jsonb_build_object('applied',true);
 end if;
 raise exception 'Unknown catalog action';
end $$;
create function public.ticket_catalog_admin(p_user uuid,p_action text,p_data jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$ select ticketing_private.ticket_catalog_admin(p_user,p_action,p_data); $$;

create or replace function ticketing_private.guest_checkout(p_action text,p_data jsonb) returns jsonb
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
  perform ticketing_private.ticket_selection(p_data->'qty');
  if jsonb_typeof(p_data->'qty') is distinct from 'object' then raise exception 'Select tickets'; end if;
  for item in select key,value from jsonb_each_text(p_data->'qty') loop
   if item.key !~ '^[a-z][a-z0-9_]{0,39}$' or item.key='crew' or item.value is null or item.value !~ '^[0-9]{1,3}$' then raise exception 'Invalid ticket selection'; end if;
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
create or replace function ticketing_private.ticket_command(p_action text, p_user uuid, p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare
 ev events; usr auth.users; ord orders; tk tickets; typ ticket_types; tr ticket_transfers;
 credential ticket_credentials; item record; result jsonb; total bigint := 0; qty integer;
 current_day uuid; scan ticket_checkins; staff_role text; token text; oid uuid; profile jsonb;
begin
 select * into ev from events where slug='takeoff-tokyo-2027';
 if p_action='catalog' then
  return jsonb_build_object('salesEnabled',ev.sales_enabled and now()<ev.starts_at,
   'types',coalesce((select jsonb_agg(jsonb_build_object('code',tt.code,'label',tt.label,'amount',pp.amount,'currency',pp.currency))
   from ticket_types tt join ticket_prices pp on pp.ticket_type_id=tt.id and pp.active
   where tt.event_id=ev.id and tt.public_purchase),'[]'::jsonb),
   'sectors',(select jsonb_agg(to_jsonb(s)) from sectors s),
   'currencies',(select jsonb_agg(to_jsonb(c)) from currencies c));
 end if;
 select * into usr from auth.users where id=p_user and email_confirmed_at is not null;
 if usr.id is null then raise exception 'Verified sign-in required' using errcode='28000'; end if;
 select role into staff_role from event_staff where event_id=ev.id and user_id=p_user;
 if p_action='me' then
  return jsonb_build_object('email',usr.email,'staffRole',staff_role,
   'orders',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'status',o.status,'total_amount',o.total_amount,'created_at',o.created_at) order by o.created_at desc)
      from orders o where buyer_id=p_user and event_id=ev.id),'[]'::jsonb));
 elsif p_action='order:create' then
  if not ev.sales_enabled or now()>=ev.starts_at then raise exception 'Sales are not open'; end if;
  if length(trim(coalesce(p_data->>'name',''))) not between 1 and 200 then raise exception 'Buyer name required'; end if;
  -- Serialize retries by buyer/request key, including simultaneous first requests.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || (p_data->>'requestKey'),0));
  select * into ord from orders where buyer_id=p_user and request_key=(p_data->>'requestKey')::uuid;
  if ord.id is not null then
   if ord.request_data<>p_data then raise exception 'Idempotency key already used for another selection'; end if;
  else
   if jsonb_typeof(p_data->'qty')<>'object' then raise exception 'Select tickets'; end if;
   if exists(select 1 from jsonb_object_keys(p_data->'qty') k where k !~ '^[a-z][a-z0-9_]{0,39}$' or k='crew') then raise exception 'Invalid ticket type'; end if;
   perform ticketing_private.ticket_selection(p_data->'qty');
   qty:=0;
   for item in select key,value from jsonb_each_text(p_data->'qty') loop
    if item.value !~ '^[0-9]{1,3}$' then raise exception 'Invalid quantity'; end if;
    qty:=qty+item.value::integer;
    if item.value::integer>100 then raise exception 'Maximum 100 tickets'; end if;
    if item.value::integer=0 then continue; end if;
    select pp.amount into total from ticket_prices pp join ticket_types tt on tt.id=pp.ticket_type_id
      where tt.event_id=ev.id and tt.code=item.key and tt.public_purchase and pp.active;
    if not found then raise exception 'Ticket price not configured'; end if;
   end loop;
   if qty not between 1 and 100 then raise exception 'Select 1–100 tickets'; end if;
   select sum(pp.amount*(p_data->'qty'->>tt.code)::integer) into total
    from ticket_types tt join ticket_prices pp on pp.ticket_type_id=tt.id and pp.active
    where tt.event_id=ev.id and tt.public_purchase and coalesce((p_data->'qty'->>tt.code)::integer,0)>0;
   insert into orders(event_id,buyer_id,buyer_name,buyer_email,total_amount,request_key,request_data)
    values(ev.id,p_user,trim(p_data->>'name'),usr.email,total,(p_data->>'requestKey')::uuid,p_data) returning * into ord;
   insert into order_items(order_id,ticket_type_id,price_id,quantity,unit_amount,label,stripe_price_id)
    select ord.id,tt.id,pp.id,(p_data->'qty'->>tt.code)::integer,pp.amount,tt.label,pp.stripe_price_id
    from ticket_types tt join ticket_prices pp on pp.ticket_type_id=tt.id and pp.active
    where tt.event_id=ev.id and tt.public_purchase and coalesce((p_data->'qty'->>tt.code)::integer,0)>0;
  end if;
  return to_jsonb(ord)||jsonb_build_object('items',(select jsonb_agg(to_jsonb(i)) from order_items i where order_id=ord.id));
 elsif p_action in ('order:link','order:get') then
  select * into ord from orders where id=(p_data->>'id')::uuid and buyer_id=p_user for update;
  if not found then raise exception 'Order not found' using errcode='P0002'; end if;
  if p_action='order:link' then
   if ord.stripe_session_id is not null and ord.stripe_session_id<>p_data->>'sessionId' then raise exception 'Checkout session mismatch'; end if;
   update orders set stripe_session_id=p_data->>'sessionId',checkout_url=p_data->>'url' where id=ord.id returning * into ord;
  end if;
  return (to_jsonb(ord)-'request_data')||jsonb_build_object('items',(select jsonb_agg(to_jsonb(i)) from order_items i where order_id=ord.id),
   'tickets',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'status',t.status,'held_by_buyer',t.holder_id=p_user))
   from tickets t join order_items i on i.id=t.order_item_id where i.order_id=ord.id),'[]'::jsonb));
 elsif p_action='tickets:list' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'status',t.status,'type',tt.code,'label',tt.label,
   'attendee',(select to_jsonb(a)-'ticket_id' from ticket_attendees a where ticket_id=t.id),
   'startup',(select to_jsonb(s)-'ticket_id' from startup_profiles s where ticket_id=t.id),
   'investor',(select (to_jsonb(i)-'ticket_id')||jsonb_build_object('sectors',coalesce((select jsonb_agg(sector_code) from investor_profile_sectors where ticket_id=t.id),'[]'::jsonb)) from investor_profiles i where ticket_id=t.id),
   'used',exists(select 1 from ticket_checkins where ticket_id=t.id),
   'transferable',tt.transferable and now()<ev.starts_at and not exists(select 1 from ticket_checkins where ticket_id=t.id),
   'transfer',(select jsonb_build_object('id',x.id,'email',x.recipient_email,'expires_at',x.expires_at) from ticket_transfers x where ticket_id=t.id and x.status='pending' and expires_at>now())) order by t.created_at)
   from tickets t join ticket_types tt on tt.id=t.ticket_type_id where t.holder_id=p_user and t.event_id=ev.id),'[]'::jsonb);
 elsif p_action='admin:list' then
  if staff_role<>'admin' or staff_role is null then raise exception 'Admin required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
   select t.*,tt.code,a.full_name,a.email from tickets t join ticket_types tt on tt.id=t.ticket_type_id
   left join ticket_attendees a on a.ticket_id=t.id where t.event_id=ev.id
   and (coalesce(p_data->>'type','')='' or tt.code=p_data->>'type')
   and (coalesce(p_data->>'status','')='' or t.status=p_data->>'status')
   order by t.created_at desc,t.id limit 100 offset greatest(0,coalesce((p_data->>'offset')::integer,0))) x),'[]'::jsonb);
 elsif p_action='crew:create' then
  if staff_role<>'admin' or staff_role is null then raise exception 'Admin required' using errcode='42501'; end if;
  -- Use an existing verified account. Crew onboarding UI is deliberately omitted.
  select id into oid from auth.users where lower(email)=lower(p_data->>'email') and email_confirmed_at is not null;
  if oid is null then raise exception 'Recipient must sign in once before Crew issuance'; end if;
  if length(trim(coalesce(p_data->>'name',''))) not between 1 and 200 then raise exception 'Name required'; end if;
  select * into typ from ticket_types where event_id=ev.id and code='crew';
  insert into tickets(event_id,ticket_type_id,holder_id,issuance_source,issued_by)
   values(ev.id,typ.id,oid,'crew',p_user) returning * into tk;
  insert into ticket_attendees(ticket_id,full_name,email) values(tk.id,trim(p_data->>'name'),lower(p_data->>'email'));
  insert into email_outbox(dedupe_key,recipient,template,payload) values('crew:'||tk.id,p_data->>'email','crew',jsonb_build_object('ticketId',tk.id));
  return to_jsonb(tk);
 end if;

 if p_action='transfer:accept' then
  -- Lock order: ticket first, then transfer, as used by scan/revoke/transfer endpoints.
  select ticket_id into oid from ticket_transfers where token_hash=p_data->>'tokenHash';
 elsif p_action='transfer:cancel' then
  select ticket_id into oid from ticket_transfers where id=(p_data->>'transferId')::uuid;
 elsif p_action='checkin' then
  select ticket_id into oid from ticket_credentials where token_hash=p_data->>'tokenHash';
 else oid:=(p_data->>'id')::uuid;
 end if;
 select * into tk from tickets where id=oid and event_id=ev.id for update;
 if not found then raise exception 'Ticket not found' using errcode='P0002'; end if;
 select * into typ from ticket_types where id=tk.ticket_type_id;
 if p_action='ticket:revoke' then
  if staff_role<>'admin' or staff_role is null then raise exception 'Admin required' using errcode='42501'; end if;
  update tickets set status='revoked' where id=tk.id;
  update ticket_credentials set revoked_at=now() where ticket_id=tk.id and revoked_at is null;
  update ticket_transfers set status='canceled' where ticket_id=tk.id and status='pending';
  return jsonb_build_object('revoked',true);
 end if;
 if tk.status<>'active' then raise exception 'Ticket is not active'; end if;
 if p_action='checkin' then
  if staff_role is null then raise exception 'Staff authorization required' using errcode='42501'; end if;
  if not exists(select 1 from ticket_credentials where ticket_id=tk.id and token_hash=p_data->>'tokenHash' and revoked_at is null) then raise exception 'QR code has been revoked'; end if;
  if not exists(select 1 from ticket_attendees where ticket_id=tk.id) then raise exception 'Attendee profile incomplete'; end if;
  select id into current_day from event_days where event_id=ev.id and day=(now() at time zone ev.timezone)::date;
  if current_day is null then raise exception 'No admission scheduled today'; end if;
  select * into scan from ticket_checkins where ticket_id=tk.id and event_day_id=current_day;
  if scan.id is not null then return jsonb_build_object('admitted',false,'alreadyCheckedIn',true,'checkedInAt',scan.checked_in_at); end if;
  insert into ticket_checkins(ticket_id,event_day_id,staff_id) values(tk.id,current_day,p_user) returning * into scan;
  update ticket_transfers set status='canceled' where ticket_id=tk.id and status='pending';
  return jsonb_build_object('admitted',true,'checkedInAt',scan.checked_in_at,'type',typ.label,'name',(select full_name from ticket_attendees where ticket_id=tk.id));
 elsif p_action='transfer:accept' then
  select * into tr from ticket_transfers where token_hash=p_data->>'tokenHash' for update;
  if tr.status<>'pending' or tr.expires_at<=now() or now()>=ev.starts_at then raise exception 'Transfer unavailable or expired'; end if;
  if lower(usr.email)<>lower(tr.recipient_email) then raise exception 'Sign in with the invited email' using errcode='42501'; end if;
  if tk.holder_id<>tr.sender_id or exists(select 1 from ticket_checkins where ticket_id=tk.id) then raise exception 'Ticket cannot be transferred'; end if;
  update ticket_transfers set status='accepted',accepted_by=p_user,accepted_at=now() where id=tr.id;
  update tickets set holder_id=p_user where id=tk.id;
  update ticket_credentials set revoked_at=now() where ticket_id=tk.id and revoked_at is null;
  delete from startup_profiles where ticket_id=tk.id;
  delete from investor_profiles where ticket_id=tk.id;
  delete from ticket_attendees where ticket_id=tk.id;
  insert into email_outbox(dedupe_key,recipient,template,payload)
   select 'accepted:'||tr.id||':'||u.id,u.email,'accepted',jsonb_build_object('ticketId',tk.id) from auth.users u where id in (p_user,tr.sender_id);
  return jsonb_build_object('ticketId',tk.id);
 end if;
 if tk.holder_id<>p_user then raise exception 'Ticket belongs to another holder' using errcode='42501'; end if;
 if p_action='attendee:save' then
  if exists(select 1 from ticket_checkins where ticket_id=tk.id) then raise exception 'Profile cannot change after admission'; end if;
  if length(trim(coalesce(p_data->>'name',''))) not between 1 and 200 then raise exception 'Name required'; end if;
  insert into ticket_attendees(ticket_id,full_name,email,company,role)
   values(tk.id,trim(p_data->>'name'),usr.email,nullif(p_data->>'company',''),nullif(p_data->>'role',''))
   on conflict(ticket_id) do update set full_name=excluded.full_name,email=excluded.email,company=excluded.company,role=excluded.role,updated_at=now();
  profile:=coalesce(p_data->'profile','{}');
  if typ.code='startup' then
   insert into startup_profiles(ticket_id,business_description,funding_amount,funding_currency,funding_stage,target_vc_types)
    values(tk.id,profile->>'business_description',(profile->>'funding_amount')::bigint,profile->>'funding_currency',nullif(profile->>'funding_stage',''),profile->>'target_vc_types')
    on conflict(ticket_id) do update set business_description=excluded.business_description,funding_amount=excluded.funding_amount,funding_currency=excluded.funding_currency,funding_stage=excluded.funding_stage,target_vc_types=excluded.target_vc_types;
  elsif typ.code='investor' then
   insert into investor_profiles(ticket_id,investment_min,investment_max,investment_currency,leads_deals,invests_internationally,seeking_lps,other_sector)
    values(tk.id,(profile->>'investment_min')::bigint,(profile->>'investment_max')::bigint,profile->>'investment_currency',
    (profile->>'leads_deals')::boolean,(profile->>'invests_internationally')::boolean,(profile->>'seeking_lps')::boolean,profile->>'other_sector')
    on conflict(ticket_id) do update set investment_min=excluded.investment_min,investment_max=excluded.investment_max,investment_currency=excluded.investment_currency,
    leads_deals=excluded.leads_deals,invests_internationally=excluded.invests_internationally,seeking_lps=excluded.seeking_lps,other_sector=excluded.other_sector;
   delete from investor_profile_sectors where ticket_id=tk.id;
   insert into investor_profile_sectors select tk.id,v from jsonb_array_elements_text(coalesce(profile->'sectors','[]')) v;
  end if;
  return jsonb_build_object('saved',true);
 elsif p_action='qr' then
  if not exists(select 1 from ticket_attendees where ticket_id=tk.id) then raise exception 'Complete your attendee details first'; end if;
  select * into credential from ticket_credentials where ticket_id=tk.id and revoked_at is null;
  if not found then
   oid:=gen_random_uuid();
   insert into ticket_credentials(id,ticket_id,version,token_hash)
    values(oid,tk.id,(select coalesce(max(version),0)+1 from ticket_credentials where ticket_id=tk.id),encode(digest(oid::text,'sha256'),'hex')) returning * into credential;
  end if;
  return jsonb_build_object('credentialId',credential.id);
 elsif p_action='transfer:create' then
  if not typ.transferable or now()>=ev.starts_at or exists(select 1 from ticket_checkins where ticket_id=tk.id) then raise exception 'Ticket cannot be transferred'; end if;
  if lower(usr.email)=lower(p_data->>'email') then raise exception 'Choose a different recipient'; end if;
  update ticket_transfers set status='expired' where ticket_id=tk.id and status='pending' and expires_at<=now();
  if exists(select 1 from ticket_transfers where ticket_id=tk.id and status='pending') then raise exception 'Cancel the pending transfer first'; end if;
  insert into ticket_transfers(ticket_id,sender_id,recipient_email,token_hash,expires_at)
   values(tk.id,p_user,lower(p_data->>'email'),p_data->>'tokenHash',least(now()+interval '72 hours',ev.starts_at)) returning * into tr;
  insert into email_outbox(dedupe_key,recipient,template,payload) values('transfer:'||tr.id,tr.recipient_email,'transfer',jsonb_build_object('token',p_data->>'token','transferId',tr.id));
  return jsonb_build_object('id',tr.id,'expiresAt',tr.expires_at);
 elsif p_action='transfer:cancel' then
  update ticket_transfers set status='canceled' where ticket_id=tk.id and id=(p_data->>'transferId')::uuid and sender_id=p_user and status='pending';
  if not found then raise exception 'Pending transfer not found' using errcode='P0002'; end if;
  return jsonb_build_object('canceled',true);
 end if;
 raise exception 'Unknown action';
end $$;
create or replace function ticketing_private.discount_quote(p_user uuid,p_data jsonb,p_order uuid default null)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare ev events; dc discount_codes; subtotal bigint; eligible bigint; saving bigint; begin
 if p_user is not null and not exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null) then raise exception 'Verified sign-in required' using errcode='28000'; end if;
 select * into ev from events where slug='takeoff-tokyo-2027';
 if not ev.sales_enabled or now()>=ev.starts_at then raise exception 'Sales are not open'; end if;
 if p_order is null then perform ticketing_private.ticket_selection(p_data->'qty'); end if;
 select * into dc from discount_codes where event_id=ev.id and code=upper(trim(p_data->>'discountCode')) and active and deleted_at is null for update;
 if not found then raise exception 'Discount code is invalid or inactive'; end if;
 if p_order is null then
  if jsonb_typeof(p_data->'qty') is distinct from 'object' then raise exception 'Invalid ticket selection'; end if;
  if exists(select 1 from jsonb_each_text(p_data->'qty') where key !~ '^[a-z][a-z0-9_]{0,39}$' or key='crew' or value !~ '^[0-9]{1,3}$') then raise exception 'Invalid ticket selection'; end if;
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
create or replace function ticketing_private.discount_admin(p_action text,p_user uuid,p_data jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare ev uuid; dc discount_codes; associated uuid[]; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null) then raise exception 'Admin required' using errcode='42501'; end if;
 if p_action='discount:list' then
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
   select d.*,coalesce((select jsonb_agg(t.code order by t.code) from discount_ticket_types a join ticket_types t on t.id=a.ticket_type_id where a.discount_id=d.id),'[]'::jsonb) as tickets,
    (select count(*) from orders where discount_id=d.id and paid_at is not null) as usage_count
   from discount_codes d where d.event_id=ev and (d.deleted_at is null or exists(select 1 from orders where discount_id=d.id and paid_at is not null))) x),'[]'::jsonb);
 end if;
 if p_action<>'discount:create' then
  select * into dc from discount_codes where id=(p_data->>'id')::uuid and event_id=ev for update;
  if not found then raise exception 'Discount not found' using errcode='P0002'; end if;
 end if;
 if p_action='discount:uses' then
  return coalesce((select jsonb_agg(to_jsonb(x)) from (select id as order_id,buyer_email as email,buyer_name,paid_at,discount_code,discount_percentage,discount_amount,currency,status
   from orders where discount_id=dc.id and paid_at is not null order by paid_at desc,id limit 100 offset greatest(0,coalesce((p_data->>'offset')::integer,0))) x),'[]'::jsonb);
 elsif p_action='discount:delete' then
  -- Keep tombstones for outstanding Stripe sessions; they can still complete at their captured price.
  update discount_codes set deleted_at=now(),active=false where id=dc.id;
  return jsonb_build_object('deleted',true);
 elsif p_action in ('discount:create','discount:update') then
  if p_action='discount:update' and dc.deleted_at is not null then raise exception 'Discount has been deleted'; end if;
  if coalesce(p_data->>'code','') !~ '^[A-Z0-9][A-Z0-9_-]{0,39}$' then raise exception 'Invalid discount code'; end if;
  if jsonb_typeof(p_data->'tickets') is distinct from 'array' or jsonb_array_length(p_data->'tickets')=0 then raise exception 'Select specific ticket types'; end if;
  if exists(select 1 from jsonb_array_elements_text(p_data->'tickets') v where not exists(select 1 from ticket_types t where t.event_id=ev and t.code=v and t.code<>'crew' and t.deleted_at is null)) then raise exception 'Only purchasable tickets can be discounted'; end if;
  select array_agg(id) into associated from ticket_types where event_id=ev and code<>'crew' and deleted_at is null and code in (select jsonb_array_elements_text(p_data->'tickets'));
  if p_action='discount:create' then
   insert into discount_codes(event_id,code,percentage,active) values(ev,p_data->>'code',(p_data->>'percentage')::numeric,coalesce((p_data->>'active')::boolean,true)) returning * into dc;
  else
   update discount_codes set code=p_data->>'code',percentage=(p_data->>'percentage')::numeric,active=coalesce((p_data->>'active')::boolean,true) where id=dc.id returning * into dc;
  end if;
  delete from discount_ticket_types where discount_id=dc.id;
  insert into discount_ticket_types select dc.id,unnest(associated);
  return to_jsonb(dc);
 end if;
 raise exception 'Unknown discount operation';
end $$;
create or replace function ticketing_private.process_stripe_event(p_data jsonb) returns jsonb
language plpgsql security definer set search_path=public,extensions as $$
declare ord orders; i record;
begin
 if coalesce(p_data->>'type','') not in (
  'checkout.session.completed','checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed','checkout.session.expired'
 ) then raise exception 'Unsupported checkout event'; end if;
 -- Roll back this marker too if any fulfillment operation fails.
 insert into stripe_events(id,type) values(p_data->>'eventId',p_data->>'type') on conflict do nothing;
 if not found then return jsonb_build_object('duplicate',true); end if;
 select * into ord from orders where id=(p_data->>'orderId')::uuid for update;
 if not found then raise exception 'Order not found'; end if;
 if ord.stripe_session_id is not null and ord.stripe_session_id<>p_data->>'sessionId' then raise exception 'Session mismatch'; end if;
 if p_data->>'type' in ('checkout.session.expired','checkout.session.async_payment_failed') then
  update orders set status=case when p_data->>'type'='checkout.session.expired' then 'expired' else 'failed' end where id=ord.id and status='pending' and paid_at is null;
  return jsonb_build_object('processed',true);
 end if;
 if coalesce(p_data->>'paymentStatus','') not in ('paid','no_payment_required') then return jsonb_build_object('waiting',true); end if;
 if (p_data->>'amount')::bigint is distinct from ord.total_amount or upper(p_data->>'currency') is distinct from ord.currency then raise exception 'Payment total mismatch'; end if;
 if ord.paid_at is not null or ord.status not in ('pending','failed','expired') then return jsonb_build_object('duplicate',true); end if;
 perform t.id from ticket_types t where t.id in(select ticket_type_id from order_items where order_id=ord.id) order by t.id for no key update;
 if ord.discount_id is not null then perform 1 from discount_codes where id=ord.discount_id for update; end if;
 update orders set status='paid',paid_at=now(),stripe_session_id=p_data->>'sessionId',stripe_payment_intent_id=p_data->>'paymentIntent' where id=ord.id;
 for i in select * from order_items where order_id=ord.id loop
  insert into tickets(event_id,ticket_type_id,order_item_id,item_sequence,holder_id,issuance_source)
   select ord.event_id,i.ticket_type_id,i.id,n,ord.buyer_id,'purchase' from generate_series(1,i.quantity) n;
 end loop;
 insert into email_outbox(dedupe_key,recipient,template,payload) values('paid:'||ord.id,ord.buyer_email,'purchase',jsonb_build_object('orderId',ord.id));
 return jsonb_build_object('processed',true);
end $$;
create or replace function public.ticket_command(p_action text,p_user uuid,p_data jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$ begin
 if p_action='crew:create' and not exists(select 1 from public.ticket_types t join public.events e on e.id=t.event_id where e.slug='takeoff-tokyo-2027' and t.code='crew' and t.deleted_at is null) then raise exception 'Crew ticket type has been deleted'; end if;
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

revoke all on function public.ticket_catalog_admin(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ticket_catalog_admin(uuid,text,jsonb) to service_role;
revoke all on all functions in schema ticketing_private from public,anon,authenticated;
grant execute on all functions in schema ticketing_private to service_role;
commit;
