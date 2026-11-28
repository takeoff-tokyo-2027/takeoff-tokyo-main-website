begin;
-- Replace previously installed processors without touching existing payments or admissions.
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

create or replace function public.sponsor_command(p_action text,p_user uuid default null,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=public as $$
declare ev uuid; inv sponsor_invoices; attempt sponsor_checkout_attempts; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if ev is null then raise exception 'Event not configured'; end if;
 if coalesce(p_action,'') not in ('list','create','update','delete','views','public','view','checkout','link','payment') then
  raise exception 'Unknown sponsor operation' using errcode='42501';
 end if;
 if p_action='payment' and coalesce(p_data->>'type','') not in (
  'checkout.session.completed','checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed','checkout.session.expired'
 ) then
  raise exception 'Unsupported checkout event';
 end if;
 if p_action in ('list','create','update','delete','views') then
  if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id
   where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null)
   then raise exception 'Admin required' using errcode='42501'; end if;
 end if;
 if p_action='list' then
  return jsonb_build_object('sponsors',coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object(
   'view_count',(select count(*) from sponsor_views v where v.invoice_id=i.id),
   'checkout_locked',checkout.processing or checkout.expires_at is not null,
   'checkout_expires_at',case when not checkout.processing then checkout.expires_at end)
   order by i.created_at desc)
   from sponsor_invoices i
   cross join lateral (
    select coalesce(bool_or(a.status='processing'),false) as processing,
     max(a.expires_at) filter (where a.status='pending') as expires_at
    from sponsor_checkout_attempts a where a.invoice_id=i.id and
     (a.status='processing' or (a.status='pending' and a.expires_at>now()))
   ) checkout
   where i.event_id=ev and i.deleted_at is null),'[]'::jsonb));
 end if;
 if p_action='create' then
  -- Idempotent creation after a lost HTTP response; slugs remain reserved after deletion.
  perform pg_advisory_xact_lock(hashtextextended(p_data->>'requestKey',29));
  select * into inv from sponsor_invoices where request_key=(p_data->>'requestKey')::uuid;
  if found then
   if inv.event_id<>ev or inv.deleted_at is not null or inv.name is distinct from p_data->>'name' or
    inv.slug is distinct from p_data->>'slug' or inv.amount is distinct from (p_data->>'amount')::bigint or
    inv.currency is distinct from p_data->>'currency' or inv.perks is distinct from p_data->'perks' or
    inv.contact_email is distinct from p_data->>'contactEmail' then
    raise exception 'This request already created a different invoice. Close the form and refresh.';
   end if;
   return to_jsonb(inv);
  end if;
  insert into sponsor_invoices(event_id,request_key,name,slug,amount,currency,perks,contact_email)
   values(ev,(p_data->>'requestKey')::uuid,p_data->>'name',p_data->>'slug',(p_data->>'amount')::bigint,
    p_data->>'currency',p_data->'perks',p_data->>'contactEmail') returning * into inv;
  return to_jsonb(inv);
 end if;
 if p_action in ('public','view','checkout') then
  select * into inv from sponsor_invoices where event_id=ev and slug=p_data->>'slug' and deleted_at is null for update;
 elsif p_action in ('payment','link') then
  -- Lock invoice before attempt, matching checkout/admin lock ordering.
  select i.* into inv from sponsor_invoices i join sponsor_checkout_attempts a on a.invoice_id=i.id
   where i.event_id=ev and a.id=(p_data->>'id')::uuid for update of i;
 else
  select * into inv from sponsor_invoices where event_id=ev and id=(p_data->>'id')::uuid and deleted_at is null for update;
 end if;
 if inv.id is null then raise exception 'Sponsor link not found' using errcode='P0002'; end if;
 if p_action in ('public','view') then
  if p_action='view' then
   insert into sponsor_views(invoice_id,city,country) values(inv.id,left(p_data->>'city',100),left(p_data->>'country',100));
  end if;
  return jsonb_build_object('name',inv.name,'slug',inv.slug,'amount',inv.amount,'currency',inv.currency,'perks',inv.perks,'status',inv.status);
 end if;
 if p_action='views' then
  return jsonb_build_object('views',coalesce((select jsonb_agg(to_jsonb(v) order by viewed_at desc)
   from (select viewed_at,city,country from sponsor_views where invoice_id=inv.id order by viewed_at desc limit 500) v),'[]'::jsonb));
 end if;
 if p_action in ('update','delete') then
  if inv.status<>'pending' or exists(select 1 from sponsor_checkout_attempts where invoice_id=inv.id and
   (status='processing' or (status='pending' and expires_at>now()))) then
   raise exception 'Only unpaid invoices without an active checkout can be changed. Checkouts expire after 31 minutes.';
  end if;
  if p_action='delete' then update sponsor_invoices set deleted_at=now() where id=inv.id; return '{}'::jsonb; end if;
  if (p_data->>'version')::integer is distinct from inv.version then raise exception 'Invoice changed. Reload before editing.'; end if;
  update sponsor_invoices set name=p_data->>'name',slug=p_data->>'slug',amount=(p_data->>'amount')::bigint,
   currency=p_data->>'currency',perks=p_data->'perks',contact_email=p_data->>'contactEmail',version=version+1
   where id=inv.id returning * into inv;
  return to_jsonb(inv);
 end if;
 if p_action='checkout' then
  if inv.status<>'pending' or exists(select 1 from sponsor_checkout_attempts where invoice_id=inv.id and status='processing') then
   raise exception 'This invoice is already paid or awaiting payment confirmation'; end if;
  select * into attempt from sponsor_checkout_attempts where invoice_id=inv.id and status='pending' and expires_at>now() order by created_at desc limit 1;
  if found then
   if attempt.email<>p_data->>'email' then raise exception 'A checkout is already open for this invoice. Try again after it expires.'; end if;
   if attempt.checkout_url is null and attempt.expires_at<now()+interval '30 minutes' then
    raise exception 'Checkout preparation timed out. Please try again after the current attempt expires.';
   end if;
   return to_jsonb(attempt);
  end if;
  insert into sponsor_checkout_attempts(invoice_id,version,sponsor_name,amount,currency,perks,name,email,expires_at)
   values(inv.id,inv.version,inv.name,inv.amount,inv.currency,inv.perks,p_data->>'name',p_data->>'email',now()+interval '31 minutes') returning * into attempt;
  return to_jsonb(attempt);
 end if;
 select * into attempt from sponsor_checkout_attempts where id=(p_data->>'id')::uuid for update;
 if p_action='link' then
  if attempt.session_id is not null and attempt.session_id<>p_data->>'sessionId' then raise exception 'Checkout mismatch'; end if;
  update sponsor_checkout_attempts set session_id=p_data->>'sessionId',checkout_url=p_data->>'url' where id=attempt.id;
  return '{}'::jsonb;
 end if;
 if p_action='payment' then
  if inv.id::text is distinct from p_data->>'invoiceId' or
   (attempt.session_id is not null and attempt.session_id<>p_data->>'sessionId') then raise exception 'Checkout mismatch'; end if;
  if (p_data->>'amount')::bigint is distinct from attempt.amount or upper(p_data->>'currency') is distinct from attempt.currency then
   raise exception 'Sponsor payment amount mismatch';
  end if;
  insert into stripe_events(id,type) values(p_data->>'eventId',p_data->>'type') on conflict do nothing;
  if not found then return '{}'::jsonb; end if;
  if attempt.paid_at is not null or attempt.status not in ('pending','processing','failed','expired') then return '{}'::jsonb; end if;
  update sponsor_checkout_attempts set session_id=p_data->>'sessionId' where id=attempt.id;
  if p_data->>'paymentStatus'='paid' then
   update sponsor_checkout_attempts set status='paid',paid_at=now(),payment_intent=p_data->>'paymentIntent' where id=attempt.id;
   -- A mismatched earlier collection may have left paid_at null. Never hide its review
   -- warning, and inspect the other collected attempts under the invoice lock.
   if inv.version<>attempt.version or inv.deleted_at is not null or inv.paid_at is not null
    or inv.status='needs_review' or exists(select 1 from sponsor_checkout_attempts
     where invoice_id=inv.id and id<>attempt.id and status='paid') then
    update sponsor_invoices set status='needs_review',deleted_at=null where id=inv.id and status in ('pending','processing','paid','needs_review');
   else
    update sponsor_invoices set status='paid',paid_at=now() where id=inv.id and status in ('pending','processing');
   end if;
   insert into email_outbox(dedupe_key,recipient,template,payload) values('sponsor:'||attempt.id,attempt.email,'sponsor',
    jsonb_build_object('sponsorName',attempt.sponsor_name,'name',attempt.name,'amount',attempt.amount,'currency',attempt.currency,'perks',attempt.perks,'slug',inv.slug)) on conflict do nothing;
  elsif p_data->>'type' in ('checkout.session.expired','checkout.session.async_payment_failed') then
   update sponsor_checkout_attempts set status=case when p_data->>'type'='checkout.session.expired' then 'expired' else 'failed' end where id=attempt.id;
   if inv.status='processing' and not exists(select 1 from sponsor_checkout_attempts
    where invoice_id=inv.id and status in ('paid','processing')) then
    update sponsor_invoices set status='pending' where id=inv.id;
   end if;
  -- Unpaid completion cannot revive a failed or expired attempt. Verified payment success above still can.
  elsif p_data->>'type'='checkout.session.completed' and attempt.status in ('pending','processing') then
   update sponsor_checkout_attempts set status='processing' where id=attempt.id;
   update sponsor_invoices set status='processing' where id=inv.id and status='pending';
  end if;
  return '{}'::jsonb;
 end if;
 raise exception 'Unknown sponsor operation' using errcode='42501';
end $$;
revoke all on function public.sponsor_command(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sponsor_command(text,uuid,jsonb) to service_role;
commit;
