import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { websiteMigrations } from '../scripts/sponsor-migrations.mjs';

export function canonicalMigrations() {
  const root = process.env.SCHEMA_REPO_DIR || fileURLToPath(new URL('..', import.meta.url));
  const directory = resolve(root, 'supabase/migrations');
  return readdirSync(directory)
    .filter((name) => name.endsWith('.sql') && !websiteMigrations.includes(name))
    .sort()
    .map((name) => readFileSync(resolve(directory, name), 'utf8'));
}
