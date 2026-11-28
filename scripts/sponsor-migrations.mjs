import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const websiteMigrations = [
  '20261128090000_sponsor_invoices.sql',
  '20261128090001_sponsor_payment_state_fixes.sql',
  '20261128090002_sponsor_invoice_reconciliation.sql',
  '20261128090003_sponsor_checkout_countdown.sql',
  '20261128090004_sponsor_checkout_safeguards.sql',
  '20261128090005_sponsor_slug_and_crew_issuance.sql',
  '20261128090416_sponsor_payment_lifecycle.sql',
  '20261128090417_checkout_only_events.sql',
  '20261128090418_sponsor_checkout_safeguards.sql',
  '20261128092436_discount_use_limits.sql',
  '20261128105202_sponsor_payment_status.sql',
  '20261128171712_admin_registrations.sql',
  '20261128174355_manual_ticket_email_delivery.sql',
  '20261128175325_registration_delivery_and_admission_history.sql',
  '20261128180029_manual_ticket_delivery_status.sql',
];
export function sponsorSQL(staging = false) {
  const schema = staging ? 'staging' : 'public';
  const privateSchema = staging ? 'staging_private' : 'ticketing_private';
  const migrations = websiteMigrations.map((version, index) => {
    let body = readFileSync(new URL(`../supabase/migrations/${version}`, import.meta.url), 'utf8')
      .replace(/^\s*begin;/i, '')
      .replace(/commit;\s*$/i, '');
    if (staging)
      body = body
        .replaceAll('ticketing_private.', 'staging_private.')
        .replaceAll('public.', 'staging.')
        .replaceAll('search_path=public', 'search_path=staging');
    // Existing installations may have applied the original SQL outside this ledger.
    if (index === 0)
      body = `if to_regprocedure('${schema}.sponsor_command(text,uuid,jsonb)') is null then\n${body}\nend if;`;
    return `if not exists(select 1 from ${privateSchema}.website_migrations where version='${version}') then
${body}
insert into ${privateSchema}.website_migrations values('${version}');
end if;`;
  });
  // The canonical schema migrations must be applied first. Keep a separate ledger
  // so the website's additions work without editing the schema checkout.
  return `begin;
create table if not exists ${privateSchema}.website_migrations(version text primary key);
alter table ${privateSchema}.website_migrations enable row level security;
revoke all on ${privateSchema}.website_migrations from public,anon,authenticated;
do $website_migration$ begin
${migrations.join('\n')}
end $website_migration$;
notify pgrst, 'reload schema';
commit;
`;
}

export function applyLocalSponsorMigration(schemaDirectory) {
  const config = readFileSync(resolve(schemaDirectory, 'supabase/config.toml'), 'utf8');
  const project = config.match(/^project_id\s*=\s*"([\w-]+)"/m)?.[1];
  if (!project) throw new Error('Local Supabase project_id is missing');
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      '--user',
      'postgres',
      `supabase_db_${project}`,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      input: sponsorSQL(),
      stdio: ['pipe', 'inherit', 'inherit'],
    },
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const output = args.find((v) => !v.startsWith('--'));
  const sql = sponsorSQL(args.includes('--staging'));
  if (output) writeFileSync(resolve(output), sql);
  else process.stdout.write(sql);
}
