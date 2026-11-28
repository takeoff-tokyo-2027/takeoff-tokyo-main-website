begin;

create index registration_email_recipient on public.email_outbox ((payload->>'ticketId'),lower(recipient))
  where template in ('registration','crew');

create or replace function ticketing_private.admin_read(p_user uuid,p_kind text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare ev uuid; result jsonb; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null) then raise exception 'Admin required' using errcode='42501'; end if;
 if p_kind='types' then
  return jsonb_build_object('salesEnabled',(select sales_enabled from events where id=ev),'ticketTypes',coalesce((select jsonb_agg(to_jsonb(tt)||jsonb_build_object('prices',coalesce((select jsonb_agg(to_jsonb(pp) order by pp.created_at desc) from ticket_prices pp where pp.ticket_type_id=tt.id),'[]'::jsonb))) from ticket_types tt where event_id=ev),'[]'::jsonb));
 end if;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]'::jsonb) into result from (
 select t.id,t.created_at,registration.status,
   registration.status='not_sent' and coalesce(mail.pending,false) as delivery_pending, t.holder_id,tt.code,coalesce(a.full_name,u.email,o.buyer_name) as full_name,coalesce(u.email,t.pending_holder_email,o.buyer_email) as email,coalesce(o.status,'not_applicable') as payment_status,
 case when scan.id is not null then jsonb_build_object('name',scan.admitted_name,'email',scan.admitted_email,'type',scan.admitted_type) end as admission,
 case when p_kind='detail' then to_jsonb(a)-'ticket_id' end as attendee,
 case when p_kind='detail' then (select to_jsonb(sp)-'ticket_id' from startup_profiles sp where ticket_id=t.id) end as startup,
 case when p_kind='detail' then (select (to_jsonb(ip)-'ticket_id')||jsonb_build_object('sectors',(select string_agg(sector_code,', ') from investor_profile_sectors where ticket_id=t.id)) from investor_profiles ip where ticket_id=t.id) end as investor,
 case when p_kind='detail' and o.id is not null then jsonb_build_object('order_id',o.id,'buyer_email',o.buyer_email,'buyer_name',o.buyer_name,'status',o.status,'total_jpy',o.total_amount,'discount_code',o.discount_code,'discount_jpy',o.discount_amount,'paid_at',o.paid_at) end as purchase,
 case when p_kind='detail' then coalesce((select jsonb_agg(jsonb_build_object('day',ed.day,'checked_in_at',c.checked_in_at,
   'name',c.admitted_name,'email',c.admitted_email,'type',c.admitted_type) order by ed.day) from ticket_checkins c join event_days ed on ed.id=c.event_day_id where c.ticket_id=t.id),'[]'::jsonb) end as checkins
 from tickets t join ticket_types tt on tt.id=t.ticket_type_id left join auth.users u on u.id=t.holder_id
 left join ticket_attendees a on a.ticket_id=t.id left join order_items oi on oi.id=t.order_item_id left join orders o on o.id=oi.order_id
 -- The outbox is also the delivery history for older manual and Crew tickets.
 left join lateral (
   select bool_or(m.status='sent') as sent, bool_or(m.status in ('pending','sending')) as pending
   from email_outbox m
   where t.issuance_source in ('admin','crew') and t.status='active'
     and m.template in ('registration','crew') and m.payload->>'ticketId'=t.id::text
     and lower(m.recipient)=lower(coalesce(u.email,t.pending_holder_email,o.buyer_email))
 ) mail on true
 cross join lateral (
   select case when t.issuance_source in ('admin','crew') and t.status='active' and not coalesce(mail.sent,false)
     then 'not_sent' else t.status end as status
 ) registration
 left join event_days filter_day on p_data->>'checkin' in ('yes','no') and filter_day.event_id=ev and filter_day.day::text=p_data->>'day'
 left join ticket_checkins scan on scan.ticket_id=t.id and scan.event_day_id=filter_day.id
 where t.event_id=ev and (coalesce(p_data->>'id','')='' or t.id=(p_data->>'id')::uuid)
 and (coalesce(p_data->>'type','')='' or (case when scan.id is not null then scan.admitted_type else tt.code end)=p_data->>'type')
 and (coalesce(p_data->>'status','')='' or registration.status=p_data->>'status')
 and (coalesce(p_data->>'payment','')='' or coalesce(o.status,'not_applicable')=p_data->>'payment')
 and (coalesce(p_data->>'q','')='' or strpos(lower(coalesce(a.full_name,o.buyer_name,'')||' '||coalesce(u.email,t.pending_holder_email,o.buyer_email,'')||' '||t.id::text||' '||coalesce(scan.admitted_name,'')||' '||coalesce(scan.admitted_email,'')),lower(p_data->>'q'))>0)
 and (coalesce(p_data->>'checkin','')='' or (scan.id is not null)=(p_data->>'checkin'='yes'))
 order by t.created_at desc,t.id limit 101 offset greatest(0,coalesce((p_data->>'offset')::integer,0))
 ) x;
 if p_kind='detail' then
  if jsonb_array_length(result)=0 then raise exception 'Registration not found' using errcode='P0002'; end if;
  return result->0;
 end if;
 return jsonb_build_object('tickets',(select coalesce(jsonb_agg(value),'[]'::jsonb) from jsonb_array_elements(result) with ordinality x(value,n) where n<=100),'hasMore',jsonb_array_length(result)>100);
end $$;

commit;
