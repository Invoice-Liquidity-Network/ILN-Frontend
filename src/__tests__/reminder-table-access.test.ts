import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guards the #1395 posture: browser code must not read or write the reminder
 * tables. These checks run on source text, so they fail the build as soon as a
 * client module queries the tables directly or imports the Supabase client.
 */

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'src');
const TABLE_QUERY = /\.from\(\s*['"`](reminder_preferences|sent_reminders)['"`]\s*\)/;
const SUPABASE_IMPORT = /from\s+['"]@\/lib\/supabase['"]/;
const CLIENT_MODULES = ['components/payer/PayerReminderOptIn.tsx', 'hooks/useLPSettings.ts'];

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__') continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.(test|stories)\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe('reminder table access (#1395)', () => {
  it('no non-test module under src/ queries reminder_preferences or sent_reminders directly', () => {
    const offenders = listSourceFiles(SRC).filter((file) =>
      TABLE_QUERY.test(readFileSync(file, 'utf8'))
    );
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it('the browser reminder components do not import the Supabase client', () => {
    for (const rel of CLIENT_MODULES) {
      const source = readFileSync(path.join(SRC, rel), 'utf8');
      expect(SUPABASE_IMPORT.test(source), rel).toBe(false);
    }
  });

  it('the lockdown migration removes the allow-all policies and revokes anon and authenticated access', () => {
    const up = readFileSync(
      path.join(ROOT, 'supabase/migrations/007_lock_down_reminder_tables.sql'),
      'utf8'
    );
    expect(up).toMatch(/drop policy if exists "local-dev-reminder-preferences"/);
    expect(up).toMatch(/drop policy if exists "local-dev-sent-reminders"/);
    expect(up).toMatch(
      /revoke all on table public\.reminder_preferences from anon, authenticated;/
    );
    expect(up).toMatch(/revoke all on table public\.sent_reminders from anon, authenticated;/);
    expect(up).not.toMatch(/using\s*\(\s*true\s*\)/i);
  });

  it('the rollback for the lockdown exists and is clearly marked as unsafe for production', () => {
    const down = readFileSync(
      path.join(ROOT, 'supabase/migrations/007_lock_down_reminder_tables.down.sql'),
      'utf8'
    );
    expect(down).toMatch(/WARNING/);
    expect(down).toMatch(/never in production/);
  });
});
