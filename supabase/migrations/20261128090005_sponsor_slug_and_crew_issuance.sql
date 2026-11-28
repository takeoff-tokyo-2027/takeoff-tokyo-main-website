begin;

create function public.keep_sponsor_slug() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  raise exception 'The payment link cannot change after the invoice is created';
end $$;
revoke all on function public.keep_sponsor_slug() from public, anon, authenticated;

create trigger keep_sponsor_slug before update of slug on public.sponsor_invoices
for each row when (old.slug is distinct from new.slug)
execute function public.keep_sponsor_slug();

create table public.crew_issuance_requests (
  request_key uuid primary key,
  ticket_id uuid not null unique references public.tickets(id),
  recipient_name text not null,
  recipient_email text not null
);
alter table public.crew_issuance_requests enable row level security;
revoke all on public.crew_issuance_requests from public, anon, authenticated;

create function public.issue_crew_ticket(p_user uuid, p_name text, p_email text, p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  prior public.crew_issuance_requests;
  issued public.tickets;
  result jsonb;
begin
  if not exists (
    select 1 from public.event_staff s join public.events e on e.id = s.event_id
    join auth.users u on u.id = s.user_id
    where e.slug = 'takeoff-tokyo-2027' and s.user_id = p_user
      and s.role = 'admin' and u.email_confirmed_at is not null
  ) then
    raise exception 'Admin required' using errcode = '42501';
  end if;
  if p_request_key is null then
    raise exception 'Crew issuance request key required' using errcode = '22023';
  end if;

  -- Hold retries until the first issuance and its outbox message commit together.
  perform pg_advisory_xact_lock(hashtextextended(p_request_key::text, 30));
  select * into prior from public.crew_issuance_requests where request_key = p_request_key;
  if found then
    select * into strict issued from public.tickets where id = prior.ticket_id;
    if issued.issued_by is distinct from p_user or prior.recipient_name is distinct from p_name
       or prior.recipient_email is distinct from p_email then
      raise exception 'Crew issuance request key already used for a different request';
    end if;
    return to_jsonb(issued);
  end if;

  result := public.ticket_command('crew:create', p_user, jsonb_build_object('name', p_name, 'email', p_email));
  insert into public.crew_issuance_requests(request_key, ticket_id, recipient_name, recipient_email)
    values (p_request_key, (result->>'id')::uuid, p_name, p_email);
  return result;
end $$;
revoke all on function public.issue_crew_ticket(uuid,text,text,uuid) from public, anon, authenticated;
grant execute on function public.issue_crew_ticket(uuid,text,text,uuid) to service_role;

commit;
