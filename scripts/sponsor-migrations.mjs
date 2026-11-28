import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const version = '20261128090000_sponsor_invoices.sql';
export function sponsorSQL(staging = false) {
  const schema = staging ? 'staging' : 'public';
  const privateSchema = staging ? 'staging_private' : 'ticketing_private';
  let body = readFileSync(new URL(`../supabase/migrations/${version}`, import.meta.url), 'utf8')
    .replace(/^\s*begin;/i, '')
    .replace(/commit;\s*$/i, '');
  if (staging)
    body = body
      .replaceAll('public.', 'staging.')
      .replaceAll('search_path=public', 'search_path=staging');
  // The canonical schema migrations must be applied first. Keep a separate ledger
  // so the website's additions work without editing the schema checkout.
  return `begin;
create table if not exists ${privateSchema}.website_migrations(version text primary key);
alter table ${privateSchema}.website_migrations enable row level security;
revoke all on ${privateSchema}.website_migrations from public,anon,authenticated;
do $website_migration$ begin
if not exists(select 1 from ${privateSchema}.website_migrations where version='${version}') then
 if to_regprocedure('${schema}.sponsor_command(text,uuid,jsonb)') is null then
${body}
 end if;
 insert into ${privateSchema}.website_migrations values('${version}');
end if;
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
