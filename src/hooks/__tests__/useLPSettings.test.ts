import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLPSettings } from '../useLPSettings';
import { notificationPreferencesStorageKey } from '@/utils/notificationHelpers';

const SETTINGS_KEY = 'iln-lp-settings';

const DEFAULT_PREFERENCES = {
  categories: { invoice: true, lp: true, governance: true, reputation: true, admin: true },
  inAppEnabled: true,
  emailEnabled: false,
  email: '',
};

const walletState = { address: null as string | null };
vi.mock('@/context/WalletContext', () => ({
  useWallet: () => walletState,
}));

// Reminder sync goes through the API client, never the reminder tables (#1395).
const saveReminderPreferenceMock = vi.fn();
const setReminderEnabledMock = vi.fn();
vi.mock('@/lib/reminders/client', () => ({
  saveReminderPreference: (...args: unknown[]) => saveReminderPreferenceMock(...args),
  setReminderEnabled: (...args: unknown[]) => setReminderEnabledMock(...args),
}));

describe('useLPSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    walletState.address = null;
    saveReminderPreferenceMock.mockReset();
    saveReminderPreferenceMock.mockResolvedValue(undefined);
    setReminderEnabledMock.mockReset();
    setReminderEnabledMock.mockResolvedValue(undefined);
  });

  it('loads default settings when nothing is stored', () => {
    const { result } = renderHook(() => useLPSettings());
    expect(result.current.isLoaded).toBe(true);
    expect(result.current.settings.minReputation).toBe(0);
    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);
  });

  it('loads minReputation but discards legacy unscoped notification preferences', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        minReputation: 40,
        notificationPreferences: {
          emailEnabled: true,
          email: 'previous-wallet@example.com',
          categories: { lp: false },
        },
      })
    );

    const { result } = renderHook(() => useLPSettings());
    expect(result.current.settings.minReputation).toBe(40);
    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toEqual({ minReputation: 40 });
  });

  it('falls back to defaults when the stored value is corrupt JSON', () => {
    localStorage.setItem(SETTINGS_KEY, '{not-json');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useLPSettings());
    expect(result.current.isLoaded).toBe(true);
    expect(result.current.settings.minReputation).toBe(0);
    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);
    consoleError.mockRestore();
  });

  it('updateSettings merges and persists the new settings without notification preferences', () => {
    const { result } = renderHook(() => useLPSettings());

    act(() => result.current.updateSettings({ minReputation: 75 }));
    expect(result.current.settings.minReputation).toBe(75);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toEqual({ minReputation: 75 });
  });

  it('does not persist or expose notification preferences without a connected wallet', () => {
    localStorage.setItem(
      notificationPreferencesStorageKey('GOTHERWALLET'),
      JSON.stringify({ inAppEnabled: false, email: 'other@example.com' })
    );
    const { result } = renderHook(() => useLPSettings());

    act(() =>
      result.current.updateNotificationPreferences({
        inAppEnabled: false,
        emailEnabled: true,
        email: 'anonymous@example.com',
      })
    );

    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(localStorage.getItem(notificationPreferencesStorageKey('GOTHERWALLET'))).toContain(
      'other@example.com'
    );
    expect(saveReminderPreferenceMock).not.toHaveBeenCalled();
    expect(setReminderEnabledMock).not.toHaveBeenCalled();
  });

  it('persists notification preferences under the connected wallet key', () => {
    walletState.address = 'GWALLET_A';
    const { result } = renderHook(() => useLPSettings());

    act(() =>
      result.current.updateNotificationPreferences({
        inAppEnabled: false,
        categories: { governance: false },
      })
    );

    expect(result.current.settings.notificationPreferences.inAppEnabled).toBe(false);
    expect(result.current.settings.notificationPreferences.categories).toEqual({
      invoice: true,
      lp: true,
      governance: false,
      reputation: true,
      admin: true,
    });
    const stored = JSON.parse(
      localStorage.getItem(notificationPreferencesStorageKey('GWALLET_A'))!
    );
    expect(stored.categories.governance).toBe(false);
    expect(stored.inAppEnabled).toBe(false);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')).not.toHaveProperty(
      'notificationPreferences'
    );
  });

  it('keeps preferences isolated when the connected wallet changes', () => {
    walletState.address = 'GWALLET_A';
    const { result, rerender } = renderHook(() => useLPSettings());

    act(() =>
      result.current.updateNotificationPreferences({
        inAppEnabled: false,
        categories: { governance: false },
        emailEnabled: true,
        email: 'a@example.com',
      })
    );

    walletState.address = 'GWALLET_B';
    rerender();
    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);

    act(() =>
      result.current.updateNotificationPreferences({
        emailEnabled: true,
        email: 'b@example.com',
        categories: { lp: false },
      })
    );
    expect(
      JSON.parse(localStorage.getItem(notificationPreferencesStorageKey('GWALLET_B'))!)
    ).toMatchObject({ email: 'b@example.com', categories: { lp: false } });

    walletState.address = 'GWALLET_A';
    rerender();
    expect(result.current.settings.notificationPreferences).toEqual({
      categories: { invoice: true, lp: true, governance: false, reputation: true, admin: true },
      inAppEnabled: false,
      emailEnabled: true,
      email: 'a@example.com',
    });
  });

  it('clears active preferences on disconnect without modifying stored wallet data', () => {
    walletState.address = 'GWALLET_A';
    const { result, rerender } = renderHook(() => useLPSettings());
    act(() => result.current.updateNotificationPreferences({ inAppEnabled: false }));

    walletState.address = null;
    rerender();
    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);

    act(() => result.current.updateNotificationPreferences({ email: 'leak@example.com' }));
    expect(localStorage.getItem(notificationPreferencesStorageKey('GWALLET_A'))).not.toContain(
      'leak@example.com'
    );
  });

  it('falls back to wallet defaults when that wallet has corrupt stored preferences', () => {
    walletState.address = 'GCORRUPT';
    localStorage.setItem(notificationPreferencesStorageKey('GCORRUPT'), '{not-json');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useLPSettings());
    expect(result.current.settings.notificationPreferences).toEqual(DEFAULT_PREFERENCES);
    consoleError.mockRestore();
  });

  it('syncs an enabled email preference through the API when a wallet is connected', async () => {
    walletState.address = 'GLPADDRESS';
    const { result } = renderHook(() => useLPSettings());

    act(() =>
      result.current.updateNotificationPreferences({ emailEnabled: true, email: 'lp@example.com' })
    );

    await waitFor(() =>
      expect(saveReminderPreferenceMock).toHaveBeenCalledWith('GLPADDRESS', 'lp@example.com', true)
    );
    expect(setReminderEnabledMock).not.toHaveBeenCalled();
  });

  it('syncs a disabled email preference through the API when a wallet is connected', async () => {
    walletState.address = 'GLPADDRESS';
    const { result } = renderHook(() => useLPSettings());

    act(() => result.current.updateNotificationPreferences({ emailEnabled: false }));

    await waitFor(() => expect(setReminderEnabledMock).toHaveBeenCalledWith('GLPADDRESS', false));
    expect(saveReminderPreferenceMock).not.toHaveBeenCalled();
  });

  it('does not sync when there is no connected wallet', () => {
    walletState.address = null;
    const { result } = renderHook(() => useLPSettings());

    act(() =>
      result.current.updateNotificationPreferences({ emailEnabled: true, email: 'lp@example.com' })
    );

    expect(saveReminderPreferenceMock).not.toHaveBeenCalled();
    expect(setReminderEnabledMock).not.toHaveBeenCalled();
  });

  it('logs an error when the API sync fails', async () => {
    walletState.address = 'GLPADDRESS';
    const failure = new Error('Failed to save reminder preference (500)');
    saveReminderPreferenceMock.mockRejectedValue(failure);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useLPSettings());
    act(() =>
      result.current.updateNotificationPreferences({ emailEnabled: true, email: 'lp@example.com' })
    );

    await waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to sync email preference to the server',
        failure
      );
    });
    consoleError.mockRestore();
  });

  it('defaults to including unknown payers, also for stored settings without a valid policy', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ minReputation: 40, unknownPayerPolicy: 'bogus' })
    );
    const { result } = renderHook(() => useLPSettings());
    expect(result.current.settings.unknownPayerPolicy).toBe('include');
  });

  it('propagates updates to other mounted instances', () => {
    const page = renderHook(() => useLPSettings());
    const modal = renderHook(() => useLPSettings());

    act(() => modal.result.current.updateSettings({ unknownPayerPolicy: 'exclude' }));
    expect(page.result.current.settings.unknownPayerPolicy).toBe('exclude');

    // A later write from the other instance must not resurrect its stale copy.
    act(() => page.result.current.updateSettings({ minReputation: 60 }));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toMatchObject({
      minReputation: 60,
      unknownPayerPolicy: 'exclude',
    });
  });

  it('persists the requireOracleVerification preference across reloads', () => {
    const first = renderHook(() => useLPSettings());
    expect(first.result.current.settings.requireOracleVerification).toBe(false);

    act(() => first.result.current.updateSettings({ requireOracleVerification: true }));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toMatchObject({
      requireOracleVerification: true,
    });

    const reloaded = renderHook(() => useLPSettings());
    expect(reloaded.result.current.settings.requireOracleVerification).toBe(true);
  });
});
