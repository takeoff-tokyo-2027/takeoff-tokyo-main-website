begin;
create function ticketing_private.admin_read(p_user uuid,p_kind text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare ev uuid; result jsonb; begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null) then raise exception 'Admin required' using errcode='42501'; end if;
 if p_kind='types' then
  return jsonb_build_object('salesEnabled',(select sales_enabled from events where id=ev),'ticketTypes',coalesce((select jsonb_agg(to_jsonb(tt)||jsonb_build_object('prices',coalesce((select jsonb_agg(to_jsonb(pp) order by pp.created_at desc) from ticket_prices pp where pp.ticket_type_id=tt.id),'[]'::jsonb))) from ticket_types tt where event_id=ev),'[]'::jsonb));
 end if;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]'::jsonb) into result from (
 select t.id,t.created_at,t.status,t.holder_id,tt.code,coalesce(a.full_name,u.email) as full_name,u.email,coalesce(o.status,'not_applicable') as payment_status,
 case when p_kind='detail' then to_jsonb(a)-'ticket_id' end as attendee,
 case when p_kind='detail' then (select to_jsonb(sp)-'ticket_id' from startup_profiles sp where ticket_id=t.id) end as startup,
 case when p_kind='detail' then (select (to_jsonb(ip)-'ticket_id')||jsonb_build_object('sectors',(select string_agg(sector_code,', ') from investor_profile_sectors where ticket_id=t.id)) from investor_profiles ip where ticket_id=t.id) end as investor,
 case when p_kind='detail' and o.id is not null then jsonb_build_object('order_id',o.id,'buyer_email',o.buyer_email,'buyer_name',o.buyer_name,'status',o.status,'total_jpy',o.total_amount,'discount_code',o.discount_code,'discount_jpy',o.discount_amount,'paid_at',o.paid_at) end as purchase,
 case when p_kind='detail' then coalesce((select jsonb_agg(jsonb_build_object('day',ed.day,'checked_in_at',c.checked_in_at) order by ed.day) from ticket_checkins c join event_days ed on ed.id=c.event_day_id where c.ticket_id=t.id),'[]'::jsonb) end as checkins
 from tickets t join ticket_types tt on tt.id=t.ticket_type_id join auth.users u on u.id=t.holder_id
 left join ticket_attendees a on a.ticket_id=t.id left join order_items oi on oi.id=t.order_item_id left join orders o on o.id=oi.order_id
 where t.event_id=ev and (coalesce(p_data->>'id','')='' or t.id=(p_data->>'id')::uuid)
 and (coalesce(p_data->>'type','')='' or tt.code=p_data->>'type')
 and (coalesce(p_data->>'status','')='' or t.status=p_data->>'status')
 and (coalesce(p_data->>'payment','')='' or coalesce(o.status,'not_applicable')=p_data->>'payment')
 and (coalesce(p_data->>'q','')='' or strpos(lower(coalesce(a.full_name,'')||' '||u.email||' '||t.id::text),lower(p_data->>'q'))>0)
 and (coalesce(p_data->>'checkin','')='' or exists(select 1 from ticket_checkins c join event_days ed on ed.id=c.event_day_id where c.ticket_id=t.id and ed.day=(p_data->>'day')::date)=(p_data->>'checkin'='yes'))
 order by t.created_at desc,t.id limit 101 offset greatest(0,coalesce((p_data->>'offset')::integer,0))
 ) x;
 if p_kind='detail' then
  if jsonb_array_length(result)=0 then raise exception 'Registration not found' using errcode='P0002'; end if;
  return result->0;
 end if;
 return jsonb_build_object('tickets',(select coalesce(jsonb_agg(value),'[]'::jsonb) from jsonb_array_elements(result) with ordinality x(value,n) where n<=100),'hasMore',jsonb_array_length(result)>100);
end $$;
create function public.admin_read(p_user uuid,p_kind text,p_data jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$ select ticketing_private.admin_read(p_user,p_kind,p_data); $$;
revoke all on function public.admin_read(uuid,text,jsonb),ticketing_private.admin_read(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.admin_read(uuid,text,jsonb),ticketing_private.admin_read(uuid,text,jsonb) to service_role;
commit;
