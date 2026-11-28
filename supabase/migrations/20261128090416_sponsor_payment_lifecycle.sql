begin;

-- A rejected Stripe create has no session to expire or deliver a webhook.
create function public.release_sponsor_checkout(p_attempt uuid) returns void
language sql security invoker set search_path=public as $$
 update sponsor_checkout_attempts set status='failed'
 where id=p_attempt and status='pending' and session_id is null and checkout_url is null;
$$;

-- The canonical catalog admin command owns edit validation and authorization.
-- Unpriced tickets can be renamed immediately. Priced tickets publish the new
-- label only after the provider price carrying that same label is ready.
create function public.save_ticket_catalog_edit(p_user uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare ev uuid; ticket ticket_types; price ticket_prices; edited jsonb;
begin
 select id into ev from events where slug='takeoff-tokyo-2027';
 if not exists(select 1 from event_staff s join auth.users u on u.id=s.user_id
  where s.event_id=ev and s.user_id=p_user and s.role='admin' and u.email_confirmed_at is not null)
  then raise exception 'Admin required' using errcode='42501'; end if;
 select * into ticket from ticket_types where event_id=ev and id=(p_data->>'id')::uuid for no key update;
 if not found then raise exception 'Ticket type not found' using errcode='P0002'; end if;
 select * into price from ticket_prices where ticket_type_id=ticket.id and active;
 if p_data ? 'previousPrice' and price.id is distinct from (p_data->>'previousPrice')::uuid then
  raise exception 'The ticket changed. Reload and try again.';
 end if;
 if price.id is not null and ticket.label is distinct from p_data->>'label' and not (p_data ? 'previousPrice') then
  return jsonb_build_object('replacesPrice',price.id,'amount',price.amount);
 end if;
 edited:=public.ticket_catalog_admin(p_user,'update',p_data);
 if p_data ? 'previousPrice' then
  update ticket_prices set active=false where id=price.id;
  insert into ticket_prices(ticket_type_id,amount,currency,stripe_price_id,active)
   values(ticket.id,price.amount,price.currency,p_data->>'stripePriceId',true);
 end if;
 return edited;
end $$;

-- A concurrent rename of an unpriced ticket must not publish a stale product name.
create function public.commit_named_ticket_price(p_user uuid,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare current_label text;
begin
 select label into current_label from ticket_types where id=(p_data->>'id')::uuid for no key update;
 if current_label is distinct from p_data->>'label' then return jsonb_build_object('conflict',true); end if;
 return public.ticket_catalog_admin(p_user,'price:commit',p_data);
end $$;
revoke all on function public.save_ticket_catalog_edit(uuid,jsonb), public.commit_named_ticket_price(uuid,jsonb)
 from public,anon,authenticated;
grant execute on function public.save_ticket_catalog_edit(uuid,jsonb), public.commit_named_ticket_price(uuid,jsonb)
 to service_role;

revoke all on function public.release_sponsor_checkout(uuid)
 from public,anon,authenticated;
grant execute on function public.release_sponsor_checkout(uuid)
 to service_role;
commit;
