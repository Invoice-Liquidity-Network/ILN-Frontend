/**
 * Browser-side reminder preference access (#1395).
 *
 * Components use these helpers instead of querying reminder_preferences with
 * the Supabase client. The browser holds only the public anon key, and the
 * tables are closed to it. All reads and writes go through /api/reminders.
 */

export interface ReminderPreferenceView {
  exists: boolean;
  enabled: boolean;
  /** Masked destination, for example "a***@example.com". Never the full address. */
  maskedEmail: string | null;
}

/** Loads the connected wallet's reminder preference in masked form. */
export async function fetchReminderPreference(address: string): Promise<ReminderPreferenceView> {
  // eslint-disable-next-line no-restricted-globals, no-restricted-syntax -- Reminder preference client; a query hook is pending
  const response = await fetch(`/api/reminders/preference?address=${encodeURIComponent(address)}`, {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Failed to load reminder preference (${response.status})`);
  }
  return (await response.json()) as ReminderPreferenceView;
}

/** Turns reminders on or off for an address that already has a preference. */
export async function setReminderEnabled(address: string, enabled: boolean): Promise<void> {
  // eslint-disable-next-line no-restricted-globals, no-restricted-syntax -- Reminder preference client; a mutation hook is pending
  const response = await fetch('/api/reminders/preference', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, enabled }),
  });
  if (!response.ok) {
    throw new Error(`Failed to update reminder preference (${response.status})`);
  }
}

/** Creates or replaces the destination email and enabled flag for an address. */
export async function saveReminderPreference(
  address: string,
  email: string,
  enabled: boolean
): Promise<void> {
  // eslint-disable-next-line no-restricted-globals, no-restricted-syntax -- Reminder preference client; a mutation hook is pending
  const response = await fetch('/api/reminders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, email, enabled }),
  });
  if (!response.ok) {
    throw new Error(`Failed to save reminder preference (${response.status})`);
  }
}
