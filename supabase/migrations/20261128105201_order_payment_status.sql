begin;

alter table public.orders drop constraint orders_status_check;
update public.orders set status = 'needs_review' where status = 'refunded';
alter table public.orders add constraint orders_status_check
  check (status in ('pending', 'paid', 'failed', 'expired', 'needs_review'));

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

commit;
