begin;

-- NULL preserves the terms of discounts created before this migration.
alter table public.discount_codes
  add column max_uses integer check (max_uses > 0);

-- Keep the canonical ticket schema's authorization, eligibility and pricing logic.
alter function ticketing_private.discount_admin(text, uuid, jsonb) rename to discount_admin_base;
create function ticketing_private.discount_admin(p_action text, p_user uuid, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  result jsonb;
  use_limit integer;
begin
  result := ticketing_private.discount_admin_base(p_action, p_user, p_data);
  if p_action = 'discount:create' then
    if jsonb_typeof(p_data->'maxUses') is distinct from 'number'
       or (p_data->>'maxUses') !~ '^[1-9][0-9]*$'
       or (p_data->>'maxUses')::numeric > 2147483647 then
      raise exception 'Maximum uses must be a positive whole number';
    end if;
    use_limit := (p_data->>'maxUses')::integer;
    update public.discount_codes set max_uses = use_limit where id = (result->>'id')::uuid;
    result := result || jsonb_build_object('max_uses', use_limit);
  elsif p_action = 'discount:update' and p_data ? 'maxUses' then
    raise exception 'Maximum uses is set when the discount is created';
  end if;
  return result;
end $$;

create function ticketing_private.check_discount_capacity(p_discount uuid, p_order uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare
  use_limit integer;
  paid bigint;
  reserved bigint;
begin
  -- Serialize checkouts for the same code. Count in a separate query after acquiring the lock.
  select max_uses into use_limit from public.discount_codes where id = p_discount for update;
  if use_limit is null then return; end if;

  select count(*) filter (where paid_at is not null), count(*) filter (
    where paid_at is null and status = 'pending'
      and (stripe_session_id is not null or created_at > clock_timestamp() - interval '30 minutes')
  ) into paid, reserved from public.orders
  where discount_id = p_discount and id is distinct from p_order;

  if paid >= use_limit then
    raise exception 'This discount code has reached its use limit';
  elsif paid + reserved >= use_limit then
    raise exception 'All remaining uses of this discount are reserved by other checkouts';
  end if;
end $$;

alter function ticketing_private.discount_quote(uuid, jsonb, uuid) rename to discount_quote_base;
create function ticketing_private.discount_quote(p_user uuid, p_data jsonb, p_order uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  quote jsonb;
begin
  quote := ticketing_private.discount_quote_base(p_user, p_data, p_order);
  perform ticketing_private.check_discount_capacity((quote->>'discountId')::uuid, p_order);
  return quote;
end $$;

-- A setup failure before the session is linked eventually releases its hold.
-- Recheck capacity before a late retry can expose a payable URL to the buyer.
create function ticketing_private.check_discount_session_link()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  perform ticketing_private.check_discount_capacity(new.discount_id, new.id);
  return new;
end $$;
create trigger check_discount_session_link before update of stripe_session_id on public.orders
  for each row when (new.discount_id is not null and new.status = 'pending'
    and old.stripe_session_id is null and new.stripe_session_id is not null)
  execute function ticketing_private.check_discount_session_link();

revoke all on function ticketing_private.discount_admin(text, uuid, jsonb),
  ticketing_private.discount_quote(uuid, jsonb, uuid),
  ticketing_private.check_discount_capacity(uuid, uuid),
  ticketing_private.check_discount_session_link() from public, anon, authenticated;
grant execute on function ticketing_private.discount_admin(text, uuid, jsonb),
  ticketing_private.discount_quote(uuid, jsonb, uuid),
  ticketing_private.check_discount_capacity(uuid, uuid) to service_role;

commit;
