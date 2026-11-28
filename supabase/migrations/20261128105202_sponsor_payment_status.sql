begin;

-- Replace both checks in the same transaction as the legacy status conversion.
alter table public.sponsor_invoices drop constraint sponsor_invoices_status_check;
alter table public.sponsor_checkout_attempts drop constraint sponsor_checkout_attempts_status_check;

update public.sponsor_invoices set status = 'needs_review' where status = 'refunded';
update public.sponsor_checkout_attempts set status = 'needs_review' where status = 'refunded';

alter table public.sponsor_invoices add constraint sponsor_invoices_status_check
  check (status in ('pending', 'processing', 'paid', 'needs_review'));
alter table public.sponsor_checkout_attempts add constraint sponsor_checkout_attempts_status_check
  check (status in ('pending', 'processing', 'paid', 'expired', 'failed', 'needs_review'));

commit;
