begin;
-- Pending receipts for invoices already under review must use the same wording as new ones.
update public.email_outbox e set payload=e.payload || '{"needsReview":true}'::jsonb
from public.sponsor_checkout_attempts a join public.sponsor_invoices i on i.id=a.invoice_id
where e.template='sponsor' and e.status in ('pending','sending') and i.status='needs_review'
 and e.dedupe_key='sponsor:'||a.id and e.payload->>'needsReview' is distinct from 'true';
commit;
