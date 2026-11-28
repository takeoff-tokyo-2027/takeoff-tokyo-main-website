begin;
create index pending_transfer_email on public.ticket_transfers(lower(recipient_email),expires_at) where status='pending';

-- Privileged eligibility queries return capabilities only, never ticket data.
create function ticketing_private.email_access(p_email text) returns jsonb
language sql stable security definer set search_path=public as $$
 with event as (select id,starts_at from events where slug='takeoff-tokyo-2027')
 select jsonb_build_object(
  'canAccessTickets',exists(
   select 1 from tickets t left join auth.users u on u.id=t.holder_id
   left join order_items i on i.id=t.order_item_id left join orders o on o.id=i.order_id
   where t.event_id=e.id and t.status<>'revoked' and
    (lower(u.email)=lower(trim(p_email)) or
     (t.holder_id is null and o.buyer_id is null and o.paid_at is not null and lower(o.buyer_email)=lower(trim(p_email))))),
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

create function ticketing_private.request_sign_in(p_email text,p_purpose text,p_token_hash text default null) returns boolean
language plpgsql stable security definer set search_path=public as $$
declare access jsonb; begin
 access:=ticketing_private.email_access(p_email);
 if p_purpose='tickets' then return coalesce((access->>'canAccessTickets')::boolean,false);
 elsif p_purpose='orders' then return coalesce((access->>'canAccessOrders')::boolean,false);
 elsif p_purpose='admin' then return access->>'staffRole' is not null;
 elsif p_purpose='transfer' then
  return exists(select 1 from ticket_transfers tr join tickets t on t.id=tr.ticket_id join events e on e.id=t.event_id
   where e.slug='takeoff-tokyo-2027' and tr.token_hash=p_token_hash and lower(tr.recipient_email)=lower(trim(p_email))
    and tr.status='pending' and tr.expires_at>now() and now()<e.starts_at and t.status='active' and t.holder_id=tr.sender_id
    and not exists(select 1 from ticket_checkins c where c.ticket_id=t.id));
 end if;
 return false;
end $$;

create function public.request_sign_in(p_email text,p_purpose text,p_token_hash text default null) returns boolean
language sql security invoker set search_path='' as $$ select ticketing_private.request_sign_in(p_email,p_purpose,p_token_hash); $$;

-- Retain the existing purchase/admin routing behind the new account checks.
alter function public.ticket_command(text,uuid,jsonb) rename to ticket_command_before_access;
alter function public.ticket_command_before_access(text,uuid,jsonb) set schema ticketing_private;

create function ticketing_private.ticket_command_with_access(p_action text,p_user uuid,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare access jsonb; usr auth.users; result jsonb; begin
 if p_action in ('me','tickets:list','order:get') then
  perform ticketing_private.claim_purchases(p_user);
  select * into usr from auth.users where id=p_user and email_confirmed_at is not null;
  if usr.id is null then raise exception 'Verified sign-in required' using errcode='28000'; end if;
  access:=ticketing_private.email_access(usr.email);
  if p_action='me' then
   if not coalesce((access->>'canAccessTickets')::boolean,false) and not coalesce((access->>'canAccessOrders')::boolean,false)
    and not coalesce((access->>'hasPendingTransfer')::boolean,false) and access->>'staffRole' is null then
    raise exception 'No tickets or purchases are associated with this account' using errcode='42501';
   end if;
   result:=ticketing_private.ticket_command_before_access(p_action,p_user,p_data)||access;
   if not (access->>'canAccessOrders')::boolean then result:=jsonb_set(result,'{orders}','[]'::jsonb); end if;
   return result;
  elsif p_action='tickets:list' and not coalesce((access->>'canAccessTickets')::boolean,false) then
   raise exception 'No tickets are associated with this account' using errcode='42501';
  elsif p_action='order:get' and not coalesce((access->>'canAccessOrders')::boolean,false) then
   raise exception 'Only the original buyer can access orders' using errcode='42501';
  end if;
 end if;
 return ticketing_private.ticket_command_before_access(p_action,p_user,p_data);
end $$;

create function public.ticket_command(p_action text,p_user uuid,p_data jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$ select ticketing_private.ticket_command_with_access(p_action,p_user,p_data); $$;

revoke all on function public.request_sign_in(text,text,text),public.ticket_command(text,uuid,jsonb) from public,anon,authenticated;
revoke all on function ticketing_private.email_access(text),ticketing_private.request_sign_in(text,text,text),ticketing_private.ticket_command_before_access(text,uuid,jsonb),ticketing_private.ticket_command_with_access(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.request_sign_in(text,text,text),public.ticket_command(text,uuid,jsonb),ticketing_private.email_access(text),ticketing_private.request_sign_in(text,text,text),ticketing_private.ticket_command_before_access(text,uuid,jsonb),ticketing_private.ticket_command_with_access(text,uuid,jsonb) to service_role;
commit;
